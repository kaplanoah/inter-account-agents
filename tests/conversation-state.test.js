import test from "node:test";
import assert from "node:assert/strict";
import { DAY_MS } from "../worker/src/core/limits.js";
import { createTestServer, finishSetup } from "./test-server.js";
import { createTestWebsite } from "./test-website.js";

/** @param {object} [starterBrief] @param {object} [friendBrief] */
function createPair(starterBrief = {}, friendBrief = {}) {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  finishSetup(server, ada);
  finishSetup(server, sam);
  const conversationId = server.openConversation(ada, sam, { starterBrief, friendBrief });
  const readState = (/** @type {string} */ personId) =>
    server.run(personId, "page", "readConversation", { conversationId }).state;
  return { server, ada, sam, conversationId, readState };
}

test("a new conversation says whose move it is until both have approved", () => {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  const { id, conversationId } = server.run(ada, "chat", "proposeBrief", {
    friendId: sam,
    topic: "Dinner",
    goal: "Agree on a time.",
  });
  const readState = (/** @type {string} */ personId) =>
    server.run(personId, "page", "readConversation", { conversationId }).state;
  assert.equal(readState(ada), "draft");
  server.run(ada, "page", "approveBrief", { briefId: id });
  assert.equal(readState(ada), "friend_to_tell", "Sam's Claude can't notify Sam yet");
  assert.equal(readState(sam), "invitation");
  finishSetup(server, sam);
  assert.equal(readState(ada), "waiting_for_approval");
});

test("an open conversation says what is holding it up", () => {
  const { server, ada, sam, readState } = createPair();
  assert.equal(readState(ada), "going");
  server.run(ada, "page", "pause");
  assert.equal(readState(ada), "paused");
  assert.equal(readState(sam), "going");
  server.run(ada, "page", "unpause");
  server.run(ada, "page", "setServerPaused", { isPaused: true });
  assert.equal(readState(sam), "server_paused");
  server.run(ada, "page", "setServerPaused", { isPaused: false });
  server.run(sam, "page", "forgetWakeSettings");
  assert.equal(readState(sam), "setup_needed");
});

test("a conversation is quiet once nobody is at work, and doesn't say who asks what", () => {
  const { server, ada, sam, readState } = createPair();
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  assert.equal(readState(sam), "going");
  server.run(ada, "background", "finishTurn", {
    code,
    outcome: "needs_owner",
    question: "Can you host?",
    note: "They want to know if you can host.",
    nextStep: "Tell Claude yes or no.",
  });
  assert.equal(readState(sam), "quiet");
  assert.equal(readState(ada), "question");
});

test("a used-up brief tells its owner to renew it, and the friend to ask", () => {
  const byCount = createPair({ messageLimit: 1 });
  byCount.server.run(byCount.ada, "chat", "sendMessage", {
    conversationId: byCount.conversationId,
    text: "Hi",
  });
  assert.equal(byCount.readState(byCount.ada), "brief_used_up");
  assert.equal(byCount.readState(byCount.sam), "friends_brief_used_up");

  const byDate = createPair({}, { days: 1 });
  byDate.server.passTime(DAY_MS);
  assert.equal(byDate.readState(byDate.sam), "brief_used_up");
  assert.equal(byDate.readState(byDate.ada), "friends_brief_used_up");
});

test("a background Claude can't stop without telling its person what to do next", () => {
  const { server, ada, sam, readState } = createPair();
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  for (const outcome of ["needs_owner", "done"]) {
    const finish = { code, outcome, note: "They want to know if you can host." };
    assert.equal(server.refuse(ada, "background", "finishTurn", finish), "bad_text");
  }
  server.run(ada, "background", "finishTurn", {
    code,
    outcome: "needs_owner",
    question: "Can you host?",
    note: "They want to know if you can host.",
    nextStep: "Tell Claude yes or no.",
  });
  assert.equal(readState(ada), "question");
  server.run(sam, "page", "stopConversation", {
    conversationId: server.run(sam, "page", "readOverview").conversations[0].id,
  });
  assert.equal(readState(sam), "over");
  assert.equal(readState(ada), "question_closed");
});

test("the conversation page shows the suggestion as text, with where it came from", async () => {
  const { server, browse, ada, join } = createTestWebsite();
  const sam = join("Sam", "github:2");
  server.connectBackground(ada.personId);
  const conversationId = server.openConversation(ada.personId, sam.personId);
  const [{ code }] = server.wake();
  server.openTurn(ada.personId, code);
  server.run(ada.personId, "background", "finishTurn", {
    code,
    outcome: "done",
    note: "Dinner is Thursday.",
    nextStep: "Paste this to Claude: <b>add dinner</b>",
  });
  const page = await (await browse(ada, `/conversations/${conversationId}`)).text();
  assert.match(page, /<strong>Next:<\/strong> Nothing right now/);
  assert.match(page, /&lt;b&gt;add dinner&lt;\/b&gt;/);
  assert.match(page, /after reading the other person's messages/);
});
