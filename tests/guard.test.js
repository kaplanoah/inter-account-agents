import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { GUARD_REFUSAL } from "../worker/src/core/guard.js";
import { findNextDueTime, tidyUp } from "../worker/src/core/housekeeping.js";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { RuleError } from "../worker/src/core/rule-error.js";
import { claimWakeups, finishWakeup } from "../worker/src/core/wakeups.js";
import { suggestAfterRefusal } from "../worker/src/doors/background-door.js";
import { describeTaskConnection } from "../worker/src/setup-steps.js";
import { createTestServer, finishSetup } from "./test-server.js";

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
  for (const connector of ["Inter-Account-Agents-background", "Inter-Account_Agents_background"]) {
    for (const tool of OUR_TOOLS) {
      assert.equal(askHook(callTool(`mcp__${connector}__${tool}`)).status, 0, tool);
    }
  }
  assert.equal(askHook(callTool("PushNotification")).status, 0);
  assert.equal(askHook(callTool("ToolSearch")).status, 0);
  for (const tool of [
    ...["TaskList", "McpTaskCheck", "Bash", "WebFetch", "SomethingNew", ""],
    "mcp__Inter-Account-Agents-background__something_new",
    "mcp__Inter-Account-Agents-background-2__open_turn",
    "mcp__Inter-Account_Agents__send_message",
    "mcp__other__Inter-Account-Agents-background__open_turn",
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
  const old = GUARD_REFUSAL.replace("version 1", "version 0");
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
    /Guard version|use only the Inter-Account Agents background tools\. Guard/,
  );
});

test("a turn that isn't open yet has to be checked first, and a slip there breaks nothing", () => {
  const { server, ada, code } = startTurn();
  assert.equal(
    server.refuse(ada, "background", "openTurn", { code, hasReadNotes: true }),
    "guard_unchecked",
  );
  assert.equal(server.run(ada, "page", "readOverview").setupStep, "done");
  assert.equal(server.openTurn(ada, code).brief.topic, "Dinner this week");
});

test("that Claude is told how the check goes, not to stop", () => {
  const refusal = new RuleError("guard_unchecked", "Not open.", "Start over.");
  assert.match(suggestAfterRefusal(refusal), /guard_answer/);
});
