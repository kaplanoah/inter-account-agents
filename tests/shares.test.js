import test from "node:test";
import assert from "node:assert/strict";
import { GUARD_REFUSAL } from "../worker/src/core/guard.js";
import { tidyUp } from "../worker/src/core/housekeeping.js";
import { LIMITS } from "../worker/src/core/limits.js";
import { createTestServer, finishSetup } from "./test-server.js";

const IDEAS = "Every change to main goes through a pull request.";

/** Ada and Sam in an open conversation, and Ada about to share something. */
function createSharer() {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  for (const personId of [ada, sam]) finishSetup(server, personId);
  const conversationId = server.openConversation(ada, sam);
  const offer = () => server.run(ada, "page", "offerShare", { conversationId }).requestId;
  const makeCode = (/** @type {string} */ requestId) =>
    server.run(ada, "page", "makeShareCode", { requestId, wanted: "" }).code;
  /** A chat's draft, as far as its owner's yes. */
  const draft = (text = IDEAS, requestId = offer()) => {
    server.run(ada, "chat", "proposeShare", { code: makeCode(requestId), text });
    const waiting = server.run(ada, "page", "readRequest", { requestId }).draft;
    assert.ok(waiting);
    return { requestId, shareId: waiting.id };
  };
  const share = (text = IDEAS) => {
    const { shareId } = draft(text);
    server.run(ada, "page", "approveShare", { shareId, text });
    return shareId;
  };
  /** Everything Ada's background Claude is given on its next start. */
  const readTurn = () => {
    const turn = server.wake().find(({ personId }) => personId === ada);
    assert.ok(turn, "Ada's background Claude starts");
    const { code } = turn;
    const first = server.run(ada, "background", "openTurn", { code, guardAnswer: GUARD_REFUSAL });
    const second = server.run(ada, "background", "openTurn", { code, hasReadNotes: true });
    server.run(ada, "background", "finishTurn", { code, outcome: "waiting" });
    return { notes: first?.unreadNotes.map(({ text }) => text), first, second };
  };
  const readNotes = () =>
    server
      .run(ada, "page", "readConversation", { conversationId })
      .sharedNotes.map(({ text }) => text);
  return { server, ada, sam, conversationId, offer, makeCode, draft, share, readTurn, readNotes };
}

test("a chat's text reaches the background Claude only after its owner's yes", () => {
  const { server, ada, sam, draft, readTurn } = createSharer();
  const { shareId } = draft();
  assert.deepEqual(readTurn().notes, []);
  assert.deepEqual(server.wake(), []);

  for (const via of /** @type {const} */ (["chat", "background"])) {
    assert.equal(server.refuse(ada, via, "approveShare", { shareId, text: IDEAS }), "not_allowed");
  }
  assert.equal(server.refuse(sam, "page", "approveShare", { shareId, text: IDEAS }), "share_gone");
  server.run(ada, "page", "approveShare", { shareId, text: IDEAS });
  assert.deepEqual(readTurn().notes, [IDEAS]);
});

test("the friend's side gets none of it from the server", () => {
  const { server, sam, conversationId, share, draft } = createSharer();
  share();
  draft("Something else, not approved.");
  const theirs = JSON.stringify([
    server.run(sam, "page", "readConversation", { conversationId }),
    server.run(sam, "page", "readOverview"),
  ]);
  assert.doesNotMatch(theirs, /pull request|not approved/);
});

test("notes come before the messages, which keep all of their own room", () => {
  const { server, sam, conversationId, share, readTurn } = createSharer();
  server.run(sam, "page", "sendMessage", { conversationId, text: "How do you do it?" });
  share();
  const { first, second } = readTurn();
  assert.deepEqual(first?.messages, []);
  assert.deepEqual(second?.unreadNotes, []);
  assert.deepEqual(
    second?.messages.map(({ text }) => text),
    ["How do you do it?"],
  );
});

test("saying the notes are read doesn't get around the lock check", () => {
  const { server, ada, share } = createSharer();
  share();
  const code = server.wake().find(({ personId }) => personId === ada)?.code ?? "";
  assert.equal(
    server.refuse(ada, "background", "openTurn", { code, hasReadNotes: true }),
    "guard_unchecked",
    "a turn that never passed the check gives nothing",
  );
});

test("a chat needs the code, and each works once, for a day, for its own person", () => {
  const { server, ada, sam, offer, makeCode } = createSharer();
  const requestId = offer();
  const text = IDEAS;
  assert.equal(server.refuse(ada, "chat", "proposeShare", { code: requestId, text }), "bad_code");

  const replaced = makeCode(requestId);
  const code = makeCode(requestId);
  assert.equal(server.refuse(ada, "chat", "proposeShare", { code: replaced, text }), "bad_code");
  assert.equal(server.refuse(sam, "chat", "readRequestByCode", { code }), "bad_code");
  server.run(ada, "chat", "readRequestByCode", { code });
  server.run(ada, "chat", "proposeShare", { code, text });
  assert.equal(server.refuse(ada, "chat", "proposeShare", { code, text }), "bad_code");

  const late = makeCode(requestId);
  server.passTime(LIMITS.shareCodeMs);
  assert.equal(server.refuse(ada, "chat", "readRequestByCode", { code: late }), "bad_code");
});

test("codes are kept only as hashes", () => {
  const { server, offer, makeCode } = createSharer();
  const code = makeCode(offer());
  const kept = JSON.stringify(server.sql.exec("SELECT * FROM share_requests").toArray());
  assert.ok(!kept.includes(code));
});

test("a newer draft can't slip in under an older one's yes", () => {
  const { server, ada, draft, readNotes } = createSharer();
  const older = draft();
  const newer = draft("Our deploy key is in a drawer.", older.requestId);
  assert.equal(
    server.refuse(ada, "page", "approveShare", { shareId: older.shareId, text: IDEAS }),
    "share_gone",
  );
  server.run(ada, "page", "approveShare", { shareId: newer.shareId, text: "We rotate keys." });
  assert.deepEqual(readNotes(), ["We rotate keys."], "what its owner sent is what is shared");
});

test("turning a draft down deletes it, and leaves room for another", () => {
  const { server, ada, draft, readNotes } = createSharer();
  const { shareId, requestId } = draft();
  server.run(ada, "page", "discardShare", { shareId });
  assert.deepEqual(server.sql.exec("SELECT * FROM shares").toArray(), []);
  assert.equal(server.run(ada, "page", "readRequest", { requestId }).draft, null);
  draft("Another try.", requestId);
  server.run(ada, "page", "cancelRequest", { requestId });
  assert.deepEqual(server.sql.exec("SELECT * FROM shares").toArray(), []);
  assert.deepEqual(readNotes(), []);
});

test("its owner can write the text, which also answers a question", () => {
  const { server, ada, conversationId, offer, readTurn } = createSharer();
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  server.run(ada, "background", "finishTurn", {
    code,
    outcome: "needs_owner",
    note: "How?",
    nextStep: "Tell me.",
  });
  server.run(ada, "page", "answerRequestYourself", { requestId: offer(), text: IDEAS });
  const { yourStatus, note } = server.run(ada, "page", "readConversation", { conversationId });
  assert.deepEqual([yourStatus, note], ["active", ""]);
  assert.deepEqual(readTurn().notes, [IDEAS]);
});

test("nothing is shared where nothing could be sent", () => {
  const { server, ada, sam, conversationId, draft } = createSharer();
  const { shareId } = draft();
  const yes = { shareId, text: IDEAS };
  server.run(ada, "page", "pause");
  assert.equal(server.refuse(ada, "page", "approveShare", yes), "paused");
  server.run(ada, "page", "unpause");
  server.run(ada, "page", "setServerPaused", { isPaused: true });
  assert.equal(server.refuse(ada, "page", "approveShare", yes), "server_paused");
  server.run(ada, "page", "setServerPaused", { isPaused: false });
  server.run(sam, "page", "stopConversation", { conversationId });
  assert.equal(server.refuse(ada, "page", "approveShare", yes), "conversation_over");
  assert.equal(server.refuse(ada, "page", "offerShare", { conversationId }), "conversation_over");
});

test("a text that wouldn't fit is refused before anyone approves it", () => {
  const { server, ada, offer, makeCode, share, draft, readTurn } = createSharer();
  const page = "x".repeat(LIMITS.shareLength);
  const requestId = offer();
  assert.equal(
    server.refuse(ada, "chat", "proposeShare", { code: makeCode(requestId), text: `${page}x` }),
    "too_long",
  );
  const fitting = Math.floor(LIMITS.sharedNotesLength / (LIMITS.shareLength + 2));
  for (let count = 0; count < fitting; count += 1) share(page);
  const code = makeCode(offer());
  assert.equal(server.refuse(ada, "chat", "proposeShare", { code, text: page }), "no_room");
  const { shareId } = draft("Short.");
  assert.equal(server.refuse(ada, "page", "approveShare", { shareId, text: page }), "no_room");
  assert.equal(readTurn().notes?.length, fitting, "none is dropped");
});

test("its owner can take a note back, and nobody else can", () => {
  const { server, ada, sam, conversationId, share, readNotes, readTurn } = createSharer();
  share();
  const [{ id: shareId }] = server.run(ada, "page", "readConversation", {
    conversationId,
  }).sharedNotes;
  server.run(sam, "page", "removeSharedNote", { conversationId, shareId });
  assert.deepEqual(readNotes(), [IDEAS]);
  server.run(ada, "page", "removeSharedNote", { conversationId, shareId });
  assert.deepEqual(readTurn().notes, []);
});

test("a draft its owner leaves alone goes after a day", () => {
  const { server, draft } = createSharer();
  draft();
  server.passTime(LIMITS.draftShareMs - 1);
  tidyUp(server.context);
  assert.equal(server.sql.exec("SELECT * FROM shares").toArray().length, 1);
  server.passTime(1);
  tidyUp(server.context);
  assert.deepEqual(server.sql.exec("SELECT * FROM shares").toArray(), []);
  assert.deepEqual(server.sql.exec("SELECT * FROM share_requests").toArray(), []);
});

test("an ended conversation keeps what was approved, as long as its messages", () => {
  const { server, ada, sam, conversationId, share, draft, readNotes } = createSharer();
  share();
  draft("Never approved.");
  server.run(sam, "page", "stopConversation", { conversationId });
  server.run(ada, "page", "stopConversation", { conversationId });
  assert.deepEqual(readNotes(), [IDEAS]);
  assert.equal(server.sql.exec("SELECT * FROM shares").toArray().length, 1);
  server.run(ada, "page", "deleteConversation", { conversationId });
  assert.deepEqual(server.sql.exec("SELECT * FROM shares").toArray(), []);
});
