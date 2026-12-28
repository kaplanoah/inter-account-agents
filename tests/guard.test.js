import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { BACKGROUND_CONNECTOR, CHAT_CONNECTOR } from "../worker/src/connector-names.js";
import { GUARD_REFUSAL, isGuardRefusal } from "../worker/src/core/guard.js";
import { findNextDueTime, tidyUp } from "../worker/src/core/housekeeping.js";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { claimWakeups, finishWakeup } from "../worker/src/core/wakeups.js";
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
  const folder = mkdtempSync(join(tmpdir(), "guard-"));
  context.after(() => rmSync(folder, { recursive: true }));
  const installed = spawnSync("bash", ["docs/background-guard.sh", folder], { encoding: "utf8" });
  assert.equal(installed.status, 0, installed.stderr);
  const hook = join(folder, "etc/claude-code/allow-only-conversation.sh");
  return {
    settingsPaths: [
      join(folder, "etc/claude-code/managed-settings.json"),
      join(folder, homedir(), ".claude/settings.json"),
    ],
    hook,
    /** @param {string} input */
    askHook: (input) => spawnSync(hook, { input, encoding: "utf8" }),
  };
}

/** @param {string} name */
const callTool = (name) => JSON.stringify({ tool_name: name, tool_input: {} });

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
  assert.equal(askHook(callTool("PushNotification")).status, 0);
  assert.equal(askHook(callTool("ToolSearch")).status, 0);
  for (const tool of [
    ...["TaskList", "McpTaskCheck", "Bash", "WebFetch", "SomethingNew", ""],
    "mcp__External-Agent-Communication__something_new",
    "mcp__External-Agent-Communication-2__open_turn",
    "mcp__other__External-Agent-Communication__open_turn",
    ...spellConnector(CHAT_CONNECTOR).map((name) => `mcp__${name}__send_message`),
    // What the connector was called before. The old lock allows only these.
    "mcp__Inter-Account-Agents-background__open_turn",
    "mcp__Inter-Account_Agents_background__open_turn",
  ]) {
    const { status, stderr } = askHook(callTool(tool));
    assert.equal(status, 2, tool);
    assert.equal(stderr.trim(), GUARD_REFUSAL, "the server knows the guard by these words");
  }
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
    assert.ok(!permissions.deny.includes("TaskList"), "a denied tool never reaches the guard");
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
  const old =
    "This Claude may use only the Inter-Account Agents background tools. Guard version 1.";
  for (const guardAnswer of ["", "[]", "Permission denied.", old]) {
    const { server, ada, sam, conversationId, code } = startTurn();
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
    server.run(ada, "background", "answerTaskTest", { code: turnCode, guardAnswer: GUARD_REFUSAL });
    assert.equal(readOverview().setupStep, "done");
    const [again] = server.wake();
    assert.equal(server.openTurn(ada, again.code).messages.length, 1);
  }
});

test("a connector's name has only letters and spaces, so both ways of writing it are known", () => {
  for (const name of [BACKGROUND_CONNECTOR, CHAT_CONNECTOR]) assert.match(name, /^[A-Za-z ]+$/);
});

test("the words of one version of the guard don't pass for another's", () => {
  assert.ok(isGuardRefusal(`Error: ${GUARD_REFUSAL}`));
  assert.ok(!isGuardRefusal(GUARD_REFUSAL.replace("version 2", "version 3")));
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
