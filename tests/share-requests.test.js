import test from "node:test";
import assert from "node:assert/strict";
import { GUARD_REFUSAL } from "../worker/src/core/guard.js";
import { tidyUp } from "../worker/src/core/housekeeping.js";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { createTestServer, finishSetup } from "./test-server.js";

const NEEDS = "How your account owner stores deploy keys";

/** Ada's background Claude in a conversation with Sam, with its first turn open. */
function createAsker() {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  for (const personId of [ada, sam]) finishSetup(server, personId);
  const conversationId = server.openConversation(ada, sam, { starterBrief: { days: 30 } });
  const openTurn = () => {
    const code = server.wake().find(({ personId }) => personId === ada)?.code;
    assert.ok(code, "Ada's background Claude starts");
    const first = server.run(ada, "background", "openTurn", { code, guardAnswer: GUARD_REFUSAL });
    server.openTurn(ada, code);
    return { code, first };
  };
  const report = /** @type {const} */ ({
    outcome: "needs_owner",
    note: "Sam asked something.",
    nextStep: "Open the request.",
  });
  const ask = (needs = NEEDS) => {
    server.run(ada, "background", "finishTurn", { code: openTurn().code, ...report, needs });
    const { openRequestId } = read();
    assert.ok(openRequestId);
    return openRequestId;
  };
  const read = () => server.run(ada, "page", "readConversation", { conversationId });
  const listRequests = () => server.sql.exec("SELECT status FROM share_requests").toArray();
  return { server, ada, sam, conversationId, openTurn, report, ask, read, listRequests };
}

test("a background Claude asks, waits for its owner, and carries on with their answer", () => {
  const { server, ada, ask, read, openTurn } = createAsker();
  const requestId = ask();
  assert.equal(read().state, "share_wanted");
  assert.equal(server.run(ada, "page", "readRequest", { requestId }).ask, NEEDS);
  assert.deepEqual(server.wake(), []);
  const { code } = server.run(ada, "page", "makeShareCode", { requestId, wanted: "" });
  const request = server.run(ada, "chat", "readRequestByCode", { code });
  assert.deepEqual([request.ask, request.wanted], [NEEDS, ""]);
  server.run(ada, "chat", "proposeShare", { code, text: "In a password manager." });
  const { draft } = server.run(ada, "page", "readRequest", { requestId });
  assert.ok(draft);
  server.run(ada, "page", "approveShare", { shareId: draft.id, text: draft.text });
  assert.notEqual(read().state, "share_wanted");
  assert.deepEqual(
    openTurn().first?.unreadNotes.map(({ text }) => text),
    ["In a password manager."],
  );
});

test("the chat gets its owner's own words beside the request", () => {
  const { server, ada, ask } = createAsker();
  const requestId = ask();
  const wanted = "Only that we use a password manager.";
  const { code } = server.run(ada, "page", "makeShareCode", { requestId, wanted });
  const request = server.run(ada, "chat", "readRequestByCode", { code });
  assert.deepEqual([request.ask, request.wanted], [NEEDS, wanted], "and still what was asked");
});

test("after a no, it carries on without, and is told not to ask again", () => {
  const { server, ada, sam, conversationId, ask, read, openTurn } = createAsker();
  const requestId = ask();
  server.run(ada, "page", "makeShareCode", { requestId, wanted: "My private words" });
  server.run(ada, "page", "declineRequest", { requestId });
  assert.notEqual(read().state, "share_wanted");
  const [{ wanted }] = server.sql.exec("SELECT wanted FROM share_requests").toArray();
  assert.equal(wanted, "", "only what it asked for is kept");
  const { code, first } = openTurn();
  assert.deepEqual(first?.declinedAsks, [NEEDS]);
  assert.doesNotMatch(JSON.stringify(first), /My private words/);
  assert.equal(server.refuse(ada, "page", "readRequest", { requestId }), "request_closed");
  server.run(ada, "background", "sendTurnMessage", { code, text: "I can't help with that." });
  const samTurn = server.wake().find(({ personId }) => personId === sam);
  assert.ok(samTurn);
  const theirs = [
    server.run(sam, "page", "readConversation", { conversationId }),
    server.run(sam, "background", "openTurn", { code: samTurn.code, guardAnswer: GUARD_REFUSAL }),
  ];
  assert.match(JSON.stringify(theirs[1]), /can't help/);
  assert.doesNotMatch(JSON.stringify(theirs), /deploy keys/);
});

test("a no takes the chat's draft with it", () => {
  const { server, ada, ask } = createAsker();
  const requestId = ask();
  const { code } = server.run(ada, "page", "makeShareCode", { requestId, wanted: "" });
  server.run(ada, "chat", "proposeShare", { code, text: "In a drawer." });
  server.run(ada, "page", "declineRequest", { requestId });
  assert.deepEqual(server.sql.exec("SELECT * FROM shares").toArray(), []);
});

test("it can ask only a few times a day", () => {
  const { server, ada, ask, openTurn, report } = createAsker();
  for (let count = 0; count < LIMITS.requestsPerConversationPerDay; count += 1) {
    const requestId = ask(`Thing ${count}`);
    server.run(ada, "page", "declineRequest", { requestId });
  }
  const { code } = openTurn();
  const oneMore = { code, ...report, needs: "One more" };
  assert.equal(server.refuse(ada, "background", "finishTurn", oneMore), "too_many_requests");
  server.run(ada, "background", "finishTurn", { code, ...report });
  server.passTime(DAY_MS);
  server.run(ada, "page", "answerRequestYourself", {
    requestId: server.run(ada, "page", "offerShare", {
      conversationId: server.run(ada, "page", "readOverview").conversations[0].id,
    }).requestId,
    text: "Here is something.",
  });
  ask("The next day");
});

test("what it needs is one short line without links, and only with a question", () => {
  const { server, ada, openTurn, report } = createAsker();
  const { code } = openTurn();
  const refuse = (/** @type {object} */ change) =>
    server.refuse(ada, "background", "finishTurn", { code, ...report, ...change });
  assert.equal(refuse({ needs: "See evil.example" }), "bad_needs");
  assert.equal(refuse({ needs: "Two\nlines" }), "bad_text");
  assert.equal(refuse({ needs: "x".repeat(LIMITS.requestLength + 1) }), "too_long");
  assert.equal(refuse({ needs: NEEDS, outcome: "waiting" }), "bad_needs");
  assert.equal(refuse({ needs: NEEDS, outcome: "done" }), "bad_needs");
  server.run(ada, "background", "finishTurn", { code, ...report, needs: NEEDS });
});

test("answering in another way closes the request", () => {
  for (const answer of [
    (/** @type {ReturnType<typeof createAsker>} */ { server, ada, conversationId }) =>
      server.run(ada, "page", "sendMessage", { conversationId, text: "In a safe." }),
    (/** @type {ReturnType<typeof createAsker>} */ { server, ada, conversationId }) => {
      const brief = { conversationId, goal: "Say it's in a safe." };
      const { id: briefId } = server.run(ada, "chat", "proposeBrief", brief);
      server.run(ada, "page", "approveBrief", { briefId });
    },
  ]) {
    const asker = createAsker();
    asker.ask();
    answer(asker);
    assert.deepEqual(asker.listRequests(), []);
    assert.notEqual(asker.read().state, "share_wanted");
  }
});

test("a request waits as long as its question, and goes when the conversation ends", () => {
  const { server, ask, listRequests, read } = createAsker();
  ask();
  server.passTime(2 * DAY_MS);
  tidyUp(server.context);
  assert.equal(read().state, "share_wanted");
  server.passTime(40 * DAY_MS);
  tidyUp(server.context);
  assert.equal(read().status, "ended");
  assert.deepEqual(listRequests(), []);
});

test("a question without a request works as it did", () => {
  const { server, ada, read, openTurn, report } = createAsker();
  server.run(ada, "background", "finishTurn", { code: openTurn().code, ...report });
  assert.equal(read().state, "question");
  assert.equal(read().openRequestId, null);
});
