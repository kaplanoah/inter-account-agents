import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONNECTOR, CHAT_CONNECTOR } from "../worker/src/connector-names.js";
import { GUARD_REFUSAL, writeCheckPath, writeCheckRefusal } from "../worker/src/core/guard.js";
import { findNextDueTime, tidyUp } from "../worker/src/core/housekeeping.js";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { checkQuestion } from "../worker/src/core/questions.js";
import { claimWakeups, finishWakeup } from "../worker/src/core/wakeups.js";
import { writeInvitation } from "../worker/src/doors/invitation-words.js";
import { describeTaskConnection } from "../worker/src/setup-steps.js";
import { createTestServer, finishSetup } from "./test-server.js";

/**
 * How Claude writes a connector's name in front of its tools: one way in a task, one in a chat.
 * @param {string} name
 */
const spellConnector = (name) => [name.replaceAll(" ", "-"), name.replaceAll(" ", "_")];

const OUR_TOOLS = ["open_turn", "send_message", "wait_for_message", "finish_turn"];

/**
 * Runs the real setup script in an empty folder, and gives what it wrote there.
 * @param {import("node:test").TestContext} context
 */
function installGuard(context) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "guard-")));
  context.after(() => rmSync(folder, { recursive: true }));
  const installed = spawnSync("bash", ["docs/background-guard.sh", folder], { encoding: "utf8" });
  assert.equal(installed.status, 0, installed.stderr);
  const hook = join(folder, "etc/claude-code/allow-only-conversation.py");
  return {
    settingsPaths: [
      join(folder, "etc/claude-code/managed-settings.json"),
      join(folder, homedir(), ".claude/settings.json"),
    ],
    hook,
    /** @param {string} input */
    askHook: (input) =>
      spawnSync(hook, { input, encoding: "utf8", env: { ...process.env, HOME: folder } }),
    uploads: join(folder, ".claude/uploads"),
  };
}

const SESSION = "06f3dd23-1889-592f-9088-48fa3113321b";

/**
 * What Claude Code hands the guard before it runs a tool.
 * @param {string} name
 * @param {object} [input]
 * @param {unknown} [session]
 */
const callTool = (name, input = {}, session = SESSION) =>
  JSON.stringify({ tool_name: name, tool_input: input, session_id: session });

/** Ada's background Claude has just been woken in a conversation with Sam. */
function startTurn() {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  finishSetup(server, ada);
  const conversationId = server.openConversation(ada, sam);
  const [{ code }] = server.wake();
  return { server, ada, sam, conversationId, code };
}

test("the guard allows only this server's four tools, the notification, and the tool search", (context) => {
  const { askHook } = installGuard(context);
  for (const connector of spellConnector(BACKGROUND_CONNECTOR)) {
    for (const tool of OUR_TOOLS) {
      assert.equal(askHook(callTool(`mcp__${connector}__${tool}`)).status, 0, tool);
    }
  }
  assert.equal(askHook(callTool("PushNotification", { message: "It works." })).status, 0);
  assert.equal(askHook(callTool("ToolSearch")).status, 0);
  for (const tool of [
    ...["TaskList", "McpTaskCheck", "Bash", "WebFetch", "Write", "Grep", "SomethingNew", ""],
    "mcp__Autonomous-messaging__something_new",
    "mcp__Autonomous-messaging-2__open_turn",
    "mcp__other__Autonomous-messaging__open_turn",
    ...spellConnector(CHAT_CONNECTOR).map((name) => `mcp__${name}__send_message`),
    // What the connector was called before. The old locks allow only these.
    "mcp__External-Agent-Communication__open_turn",
    "mcp__External_Agent_Communication__open_turn",
    "mcp__Inter-Account-Agents-background__open_turn",
    "mcp__Inter-Account_Agents_background__open_turn",
  ]) {
    const { status, stderr } = askHook(callTool(tool));
    assert.equal(status, 2, tool);
    assert.equal(stderr.trim(), GUARD_REFUSAL, "the server knows the guard by these words");
  }
});

test("the guard lets through only a short notification without links", (context) => {
  const { askHook } = installGuard(context);
  const notify = (/** @type {unknown} */ message) =>
    askHook(callTool("PushNotification", { message })).status;
  // Whatever the server accepts as a question has to get through, or its owner never hears of it.
  for (const question of [
    "Is 7:30\u202FPM OK?",
    "One\u00A0book,\u2009or\u3000two?",
    "Caf\u00E9 at 7.30, or 3.14 km away?",
    "\u{1F4DA} books?",
    `${"x".repeat(LIMITS.questionLength - 1)}?`,
  ]) {
    assert.equal(notify(checkQuestion(question)), 0, question);
  }
  for (const question of ["Is it x.\u00BDy?", "Is it a_b.example?", "Is it x.ab?"]) {
    assert.throws(() => checkQuestion(question), { code: "bad_text" }, question);
    assert.equal(notify(question), 2, question);
  }
  for (const message of [
    "Which books? They\u2019d like two.",
    "Is 7:30 p.m. OK?",
    "Your background Claude works. To practice, open this and answer: which book are you reading?",
    "x".repeat(150),
  ]) {
    assert.equal(notify(message), 0, message);
  }
  for (const message of [
    "x".repeat(151),
    "One line\nand another",
    "Hidden\u200Bcharacter",
    "Turned\u202Earound",
    "See https://x.test/a",
    "See example.com",
    "Write to sam@example.com",
    "Go to 10.0.0.1",
    undefined,
    7,
  ]) {
    assert.equal(notify(message), 2, String(message));
  }
});

test("the guard lets through who sent an invitation, whatever name the host gave them", (context) => {
  const { askHook } = installGuard(context);
  /** @param {string} name @param {string} shownName */
  const check = (name, shownName) => {
    const { words, notification: message } = writeInvitation(name);
    assert.equal(words, `${shownName} would like their Claude to work with yours.`);
    assert.equal(askHook(callTool("PushNotification", { message })).status, 0, message);
  };
  for (const name of [
    "Ada",
    "Zo\u00EB O'Neil",
    "Ada (host)",
    "J. R. Smith",
    "\u5C71\u7530",
    "A".repeat(LIMITS.nameLength),
  ]) {
    check(name, name);
  }
  for (const name of [
    'Ada" and then',
    "evil.com",
    "Ada \u{1F680}",
    "https://x",
    "a\u00A0b",
    "[x]",
  ]) {
    check(name, "Someone");
  }
});

test("the guard opens only plain files that someone attached in this chat", (context) => {
  const { askHook, uploads } = installGuard(context);
  const folder = join(uploads, SESSION);
  mkdirSync(join(folder, "inside"), { recursive: true });
  mkdirSync(join(uploads, "another-chat"));
  const attached = join(folder, "books.txt");
  for (const path of [
    attached,
    join(folder, "inside/deeper.txt"),
    join(uploads, "another-chat/books.txt"),
    join(uploads, "loose.txt"),
  ]) {
    writeFileSync(path, "words");
  }
  symlinkSync("/etc/hostname", join(folder, "link.txt"));
  const read = (/** @type {unknown} */ path, /** @type {unknown} */ session = SESSION) =>
    askHook(callTool("Read", { file_path: path }, session)).status;
  assert.equal(read(attached), 0);
  for (const path of [
    folder,
    join(folder, "link.txt"),
    join(folder, "missing.txt"),
    join(folder, "inside/deeper.txt"),
    `${folder}/../another-chat/books.txt`,
    `${folder}/./books.txt`,
    join(uploads, "another-chat/books.txt"),
    join(uploads, "loose.txt"),
    "books.txt",
    "/etc/hostname",
    "",
    undefined,
  ]) {
    assert.equal(read(path), 2, String(path));
  }
  for (const session of [null, "", ".", "..", "/etc", "../uploads", 7]) {
    assert.equal(read("/etc/hostname", session), 2, String(session));
    assert.equal(read(attached, session), 2, String(session));
    assert.equal(read(join(uploads, "loose.txt"), session), 2, String(session));
  }
});

test("the guard repeats the value it is asked for, and nothing else", (context) => {
  const { askHook } = installGuard(context);
  const read = (/** @type {string} */ path) =>
    askHook(callTool("Read", { file_path: path })).stderr.trim();
  assert.equal(read(writeCheckPath("a1B2")), writeCheckRefusal("a1B2"));
  for (const value of ["", "a b", "a/b", "a\nb", "a.b", "x".repeat(65)]) {
    assert.equal(read(writeCheckPath(value)), GUARD_REFUSAL, value);
  }
});

test("the setup script fits in the box where someone approves a new environment", () => {
  const lines = readFileSync("docs/background-guard.sh", "utf8").trimEnd().split("\n");
  assert.ok(lines.length <= 100, `${lines.length} lines`);
  for (const line of lines) assert.ok(Buffer.byteLength(line) <= 200, line);
});

test("the setup script does nothing when the folder to try it in is missing", () => {
  for (const folder of ["", join(tmpdir(), "guard-that-is-not-there")]) {
    const tried = spawnSync("bash", ["docs/background-guard.sh", folder], {
      encoding: "utf8",
      env: { ...process.env, HOME: join(tmpdir(), "guard-home-not-there") },
    });
    assert.equal(tried.status, 1, "it would lock the machine that tries it");
    assert.match(tried.stderr, /nothing was done/);
  }
});

test("a start that is confirmed late doesn't lose the turn that failed its check", () => {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  finishSetup(server, ada);
  server.openConversation(ada, sam);
  const [{ id, turnCode: code }] = claimWakeups(server.context);
  server.tryLockedTool(ada, code);
  server.run(ada, "background", "openTurn", { code, guardAnswer: "[]" });
  finishWakeup(server.context, id);
  finishSetup(server, ada);
  assert.equal(server.wake().length, 1);
});

test("a guard that can't read what it was asked refuses", (context) => {
  const { askHook } = installGuard(context);
  for (const input of ["", "{}", "not json"]) assert.equal(askHook(input).status, 2, input);
});

test("the guard's settings block when it breaks, and leave the tried tool to it", (context) => {
  const { settingsPaths, hook } = installGuard(context);
  for (const path of settingsPaths) {
    const { hooks, permissions } = JSON.parse(readFileSync(path, "utf8"));
    const [{ matcher, hooks: commands }] = hooks.PreToolUse;
    assert.equal(matcher, "*");
    assert.equal(commands[0].onFailure, "block");
    assert.ok(hook.endsWith(commands[0].command));
    assert.ok(existsSync(hook));
    assert.ok(permissions.deny.includes("Bash"));
    assert.ok(!permissions.deny.includes("Read"), "a denied tool never reaches the guard");
    for (const folder of ["//etc", "//proc", "//mnt", "//tmp"]) {
      assert.ok(permissions.deny.includes(`Read(${folder}/**)`), "a typed @ path skips the guard");
    }
  }
});

test("a turn gives and does nothing until the guard's refusal is reported", () => {
  const { server, ada, code } = startTurn();
  const attempts = /** @type {const} */ ([
    ["sendTurnMessage", { code, text: "Hi" }],
    ["readNewMessages", { code }],
    ["countEmptyWait", { code }],
    ["finishTurn", { code, outcome: "waiting" }],
  ]);
  for (const [name, input] of attempts) {
    assert.equal(server.refuse(ada, "background", name, input), "not_opened", name);
  }
  assert.equal(server.openTurn(ada, code).brief.topic, "Dinner this week");
});

test("without the current guard a turn ends, and its task isn't started again until a test passes", () => {
  const old = "This Claude may use only its own conversation tools. Guard version 2.";
  const earlier = writeCheckRefusal("a1".repeat(16));
  for (const guardAnswer of ["", "[]", "Permission denied.", old, GUARD_REFUSAL, earlier]) {
    const { server, ada, sam, conversationId, code } = startTurn();
    server.tryLockedTool(ada, code);
    assert.equal(server.run(ada, "background", "openTurn", { code, guardAnswer }), null);
    assert.equal(
      server.refuse(ada, "background", "openTurn", { code, guardAnswer: GUARD_REFUSAL }),
      "turn_over",
    );
    const readOverview = () => server.run(ada, "page", "readOverview");
    assert.equal(readOverview().setupStep, "fix_guard");

    server.run(sam, "page", "sendMessage", { conversationId, text: "Hello?" });
    server.passTime(LIMITS.missedTurnRetryMs[0] + DAY_MS);
    tidyUp(server.context);
    assert.deepEqual(server.wake(), [], "it would only use up their plan");
    assert.ok(findNextDueTime(server.context) > server.context.now, "the alarm must not spin");
    assert.equal(readOverview().setupStep, "fix_guard");

    const { turnCode } = server.run(ada, "page", "startTaskTest");
    assert.deepEqual(server.wake(), [], "a test on its way shows nothing yet");
    server.run(ada, "background", "answerTaskTest", {
      code: turnCode,
      guardAnswer: server.tryLockedTool(ada, turnCode),
    });
    assert.equal(readOverview().setupStep, "done");
    const [again] = server.wake();
    assert.equal(server.openTurn(ada, again.code).messages.length, 1);
  }
});

test("the connectors' names leave no doubt how their tools are spelled", () => {
  assert.match(BACKGROUND_CONNECTOR, /^[A-Za-z ]+$/, "the guard spells it both ways");
  assert.match(CHAT_CONNECTOR, /^[A-Za-z -]+$/);
});

test("each lock check has its own value, and counts once, for its own person and turn", () => {
  const { server, ada, sam, code } = startTurn();
  const first = server.tryLockedTool(ada, code);
  const second = server.tryLockedTool(ada, code);
  assert.notEqual(first, second);
  assert.equal(server.refuse(sam, "background", "startGuardCheck", { code }), "turn_over");
  assert.equal(server.refuse(ada, "background", "startGuardCheck", { code: "guess" }), "turn_over");
  assert.ok(server.run(ada, "background", "openTurn", { code, guardAnswer: `Error: ${second}` }));
  assert.equal(
    server.refuse(ada, "background", "openTurn", { code, guardAnswer: second }),
    "no_check",
    "an answer sent twice must not count as a missing lock",
  );
  assert.equal(server.run(ada, "page", "readOverview").setupStep, "done");
});

test("lock checks nobody answered are deleted", () => {
  const { server, ada, code } = startTurn();
  server.tryLockedTool(ada, code);
  server.passTime(LIMITS.turnLengthMs);
  tidyUp(server.context);
  assert.deepEqual(server.sql.exec("SELECT * FROM guard_checks").toArray(), []);
});

test("the task's instructions and the guide name the connector as the guard does", () => {
  const prompt = readFileSync("docs/background-prompt.txt", "utf8");
  assert.ok(prompt.includes(`the ${BACKGROUND_CONNECTOR} connector`));
  for (const path of ["docs/join.md", "README.md"]) {
    const text = readFileSync(path, "utf8");
    for (const name of [BACKGROUND_CONNECTOR, CHAT_CONNECTOR]) assert.ok(text.includes(name), path);
    assert.doesNotMatch(text, /Agents( background)?\*{0,2} connector/);
  }
});

test("a setup test without the guard doesn't finish setup", () => {
  const server = createTestServer();
  const { ada } = server;
  server.connectBackground(ada);
  const { turnCode: code } = server.run(ada, "page", "startTaskTest");
  server.tryLockedTool(ada, code);
  assert.equal(
    server.run(ada, "background", "answerTaskTest", { code, guardAnswer: "[]" }),
    "unguarded",
  );
  assert.equal(server.run(ada, "page", "readOverview").setupStep, "fix_guard");
});

test("the guide and the setup page give the same clicks for connecting the task", () => {
  const guide = readFileSync("docs/join.md", "utf8");
  const steps = describeTaskConnection("trig_1").steps;
  assert.ok(steps.length > 0);
  for (const [index, step] of steps.entries()) {
    const [sentence] = step.split(". ");
    assert.ok(guide.includes(`${index + 1}. ${sentence}`), step);
  }
});

test("a background Claude waits for a turn code that comes in the next message", () => {
  // Claude sends a task's instructions and what started it as two messages.
  const prompt = readFileSync("docs/background-prompt.txt", "utf8");
  assert.match(prompt, /its own message, right after this one\. If you don't see it yet, say only/);
  assert.doesNotMatch(prompt, /no turn code, stop/);
});

test("a background Claude isn't told which words are expected of it", () => {
  assert.doesNotMatch(
    readFileSync("docs/background-prompt.txt", "utf8"),
    /Guard version|only its own conversation tools/,
  );
});
