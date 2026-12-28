import test from "node:test";
import assert from "node:assert/strict";
import { holdsKey } from "../worker/src/core/key-shapes.js";
import { suggestAfterRefusal } from "../worker/src/doors/background-door.js";
import { RuleError } from "../worker/src/core/rule-error.js";
import { createTestServer } from "./test-server.js";

// Built from pieces, so this file doesn't hold what the search for real secrets looks for.
const KEYS = {
  "a private key": ["-----BEGIN", "RSA PRIVATE KEY-----"].join(" "),
  "a GitHub token": ["ghp", "a".repeat(36)].join("_"),
  "a newer GitHub token": ["github", "pat", "a".repeat(40)].join("_"),
  "a GitLab token": ["glpat", "a".repeat(20)].join("-"),
  "an npm token": ["npm", "a".repeat(36)].join("_"),
  "an older OpenAI key": ["sk", "a".repeat(48)].join("-"),
  "an Anthropic key": ["sk", "ant", "api03", "a".repeat(20)].join("-"),
  "an OpenAI key": ["sk", "proj", "a".repeat(24)].join("-"),
  "an Amazon key": ["AKIA", "A1B2".repeat(4)].join(""),
  "a Cloudflare token": ["cfat", "a".repeat(48)].join("_"),
  "a Google key": ["AIza", "a".repeat(35)].join(""),
  "a Slack token": ["xoxb", "1".repeat(12)].join("-"),
  "a Stripe key": ["sk", "live", "a".repeat(24)].join("_"),
};

test("a key of a known shape is found anywhere in a text", () => {
  for (const [name, key] of Object.entries(KEYS)) {
    assert.ok(holdsKey(`It is ${key}, but tell nobody.`), name);
    assert.ok(holdsKey(`MY_${key}`), `${name}, after an underscore`);
  }
});

test("talking about keys is fine", () => {
  for (const text of [
    "GitHub tokens start with ghp_ or github_pat_, and Anthropic keys with sk-ant-.",
    "The key is sk-ant-... and lives in the environment.",
    "We rotate every private key in March.",
    "Commit 5b0f129c0a1d4e5f8a7b6c5d4e3f2a1b0c9d8e7f fixed it.",
  ]) {
    assert.equal(holdsKey(text), false, text);
  }
});

test("a long text is checked at once", () => {
  const started = performance.now();
  for (const start of ["-----BEGIN ", "sk-ant-", "AKIA", "xoxb-"]) holdsKey(start.repeat(20_000));
  assert.ok(performance.now() - started < 1000);
});

test("no text with a key in it is stored, whoever wrote it", () => {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  server.connectBackground(ada);
  const conversationId = server.openConversation(ada, sam);
  const text = `Use ${KEYS["a GitHub token"]}`;
  const brief = { conversationId, goal: "Compare notes." };
  assert.equal(server.refuse(ada, "page", "sendMessage", { conversationId, text }), "holds_key");
  assert.equal(server.refuse(ada, "chat", "proposeBrief", { ...brief, goal: text }), "holds_key");
  assert.equal(
    server.refuse(ada, "chat", "proposeBrief", { ...brief, mayShare: text }),
    "holds_key",
  );
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  assert.equal(server.refuse(ada, "background", "sendTurnMessage", { code, text }), "holds_key");
  const report = { code, outcome: "done", note: text, nextStep: "Nothing." };
  assert.equal(server.refuse(ada, "background", "finishTurn", report), "holds_key");
  assert.doesNotMatch(JSON.stringify(server.sql.exec("SELECT * FROM log").toArray()), /ghp_/);
});

test("a background Claude takes the key out itself, rather than stopping", () => {
  const refusal = new RuleError("holds_key", "It holds a key.", "Take it out.");
  assert.equal(suggestAfterRefusal(refusal), "Take it out.");
});
