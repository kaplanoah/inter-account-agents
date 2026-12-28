import test from "node:test";
import assert from "node:assert/strict";
import { startsConversation } from "../worker/src/core/briefs.js";
import { GUARD_REFUSAL } from "../worker/src/core/guard.js";
import { tidyUp } from "../worker/src/core/housekeeping.js";
import { LIMITS } from "../worker/src/core/limits.js";
import { finishSetup } from "./test-server.js";
import { createTestWebsite } from "./test-website.js";

const IDEAS = "We protect main, and scan for secrets.";
const ANSWER = "We rotate keys every quarter.";

function createInviter() {
  const website = createTestWebsite();
  const { server } = website;
  const ada = website.ada;
  const sam = website.join("Sam", "github:2");
  for (const { personId } of [ada, sam]) finishSetup(server, personId);
  const start = (share = IDEAS) =>
    server.run(ada.personId, "chat", "proposeBrief", {
      friendId: sam.personId,
      topic: "Repo security",
      goal: "Compare notes.",
      share,
    });
  /** Ada's invitation, sent, and Sam's code to answer it. */
  const invite = () => {
    const { id: briefId, conversationId } = start();
    const yes = { briefId, sharedText: IDEAS };
    server.run(ada.personId, "page", "approveBrief", yes);
    const makeCode = () =>
      server.run(sam.personId, "page", "makeInvitationCode", { conversationId }).code;
    return { conversationId, makeCode };
  };
  /** What a background Claude is given on its next start. */
  const readNotes = (/** @type {string} */ personId) => {
    const code = server.wake().find((turn) => turn.personId === personId)?.code;
    assert.ok(code);
    const turn = { code, guardAnswer: GUARD_REFUSAL };
    return server
      .run(personId, "background", "openTurn", turn)
      ?.unreadNotes.map(({ text }) => text);
  };
  const countShares = () => server.sql.exec("SELECT * FROM shares").toArray().length;
  return { ...website, ada, sam, start, invite, readNotes, countShares };
}

test("each side starts with what its own chat knew, after one yes each", () => {
  const { server, ada, sam, invite, readNotes } = createInviter();
  const { conversationId, makeCode } = invite();
  const code = makeCode();
  const request = server.run(sam.personId, "chat", "readRequestByCode", { code });
  assert.equal(request.kind, "invitation");
  assert.ok(request.isTopicTheirs);
  const brief = server.run(sam.personId, "chat", "proposeBrief", {
    requestCode: code,
    goal: "Learn something.",
    share: ANSWER,
  });
  assert.equal(brief.conversationId, conversationId);
  assert.equal(brief.draftShare, ANSWER);
  server.run(sam.personId, "page", "approveBrief", { briefId: brief.id, sharedText: ANSWER });
  assert.deepEqual(readNotes(ada.personId), [IDEAS]);
  server.run(ada.personId, "page", "sendMessage", { conversationId, text: "Hello" });
  assert.deepEqual(readNotes(sam.personId), [ANSWER]);
});

test("the friend sees nothing of a text that came with an invitation", () => {
  const { server, sam, invite } = createInviter();
  const { conversationId } = invite();
  const theirs = JSON.stringify([
    server.run(sam.personId, "page", "readOverview"),
    server.run(sam.personId, "page", "readConversation", { conversationId }),
  ]);
  assert.doesNotMatch(theirs, /scan for secrets/);
});

test("the page shows brief and text together, and shares only what is sent back", async () => {
  const { server, ada, browse, submit, start } = createInviter();
  const { id: briefId, conversationId } = start();
  const page = await browse(ada, `/briefs/${briefId}`);
  assert.doesNotMatch(page.headers.get("Content-Security-Policy") ?? "", /script-src (?!'none')/);
  const body = await page.text();
  assert.match(body, /We protect main, and scan for secrets\./);
  assert.match(body, /Compare notes\.[^]*Approve both/);
  await submit(ada, "/do/approve-brief-and-share", { briefId, sharedText: "We protect main." });
  const { sharedNotes } = server.run(ada.personId, "page", "readConversation", { conversationId });
  assert.deepEqual(
    sharedNotes.map(({ text }) => text),
    ["We protect main."],
  );
});

test("clearing the text, or a yes to the brief alone, shares nothing", () => {
  for (const sharedText of [" ", undefined]) {
    const { server, ada, start, countShares } = createInviter();
    const { id: briefId } = start();
    server.run(ada.personId, "page", "approveBrief", { briefId, sharedText });
    assert.equal(countShares(), 0);
  }
});

test("a draft that came with a brief goes when its owner's friend is removed", () => {
  const { server, ada, sam, start, countShares } = createInviter();
  start();
  assert.equal(countShares(), 1);
  server.run(ada.personId, "page", "removePerson", { personId: sam.personId });
  assert.equal(countShares(), 0);
});

test("a draft goes with its brief: when it is declined, replaced, or too old", () => {
  const { server, ada, sam, start, invite, countShares } = createInviter();
  const { id: briefId } = start();
  server.run(ada.personId, "page", "declineBrief", { briefId });
  assert.equal(countShares(), 0);
  const { conversationId, makeCode } = invite();
  const propose = (/** @type {object} */ how) =>
    server.run(sam.personId, "chat", "proposeBrief", { goal: "Learn.", ...how });
  propose({ requestCode: makeCode(), share: ANSWER });
  assert.equal(countShares(), 2);
  propose({ conversationId });
  assert.equal(countShares(), 1, "Sam's newer brief has no text");
  const { id } = propose({ requestCode: makeCode(), share: ANSWER });
  server.run(sam.personId, "page", "declineBrief", { briefId: id });
  assert.equal(countShares(), 1);
  start();
  server.passTime(LIMITS.proposalLifeMs);
  tidyUp(server.context);
  assert.equal(countShares(), 1);
});

test("text comes with a brief only where someone just asked for it", () => {
  const { server, ada, sam, invite } = createInviter();
  const { conversationId, makeCode } = invite();
  const draft = { goal: "More.", share: "Something nobody asked for." };
  for (const { personId } of [ada, sam]) {
    assert.equal(
      server.refuse(personId, "chat", "proposeBrief", { ...draft, conversationId }),
      "share_needs_code",
    );
  }
  assert.equal(
    server.refuse(ada.personId, "page", "makeInvitationCode", { conversationId }),
    "not_an_invitation",
    "Ada sent it",
  );
  const code = makeCode();
  assert.equal(
    server.refuse(ada.personId, "chat", "proposeBrief", { ...draft, requestCode: code }),
    "bad_code",
  );
  assert.equal(
    server.refuse(sam.personId, "chat", "proposeShare", { code, text: ANSWER }),
    "needs_a_brief",
  );
  server.run(sam.personId, "chat", "proposeBrief", { ...draft, requestCode: code });
  assert.equal(
    server.refuse(sam.personId, "chat", "proposeBrief", { ...draft, requestCode: code }),
    "bad_code",
    "it works once",
  );
});

test("a code for sharing doesn't pass for an invitation's", () => {
  const { server, ada, sam } = createInviter();
  const conversationId = server.openConversation(ada.personId, sam.personId);
  const { requestId } = server.run(ada.personId, "page", "offerShare", { conversationId });
  const { code } = server.run(ada.personId, "page", "makeShareCode", { requestId, wanted: "" });
  const draft = { goal: "More.", share: IDEAS, requestCode: code };
  assert.equal(server.refuse(ada.personId, "chat", "proposeBrief", draft), "not_an_invitation");
});

test("an old invitation code stops working once the invitation is answered", () => {
  const { server, sam, invite } = createInviter();
  const { conversationId, makeCode } = invite();
  const code = makeCode();
  const { id: briefId } = server.run(sam.personId, "chat", "proposeBrief", {
    conversationId,
    goal: "Learn.",
  });
  server.run(sam.personId, "page", "approveBrief", { briefId });
  assert.equal(
    server.refuse(sam.personId, "chat", "proposeBrief", { requestCode: code, goal: "Again." }),
    "not_an_invitation",
  );
});

test("an invitation's page gives the message for a chat that knows about it", async () => {
  const { sam, browse, submit, invite } = createInviter();
  const { conversationId } = invite();
  const page = await (await browse(sam, `/conversations/${conversationId}`)).text();
  assert.match(page, /action="\/do\/make-invitation-code"[^]*Make a message for the chat/);
  assert.match(page, /help me answer the invitation to conversation/);
  const made = await submit(sam, "/do/make-invitation-code", { conversationId });
  const body = await made.text();
  assert.match(body, /answer request [\w-]{43}\. Show me/);
  assert.doesNotMatch(body, /Repo security/, "no words from the friend are in the message");
});

test("only a brief for a new conversation gets a new key", () => {
  assert.ok(startsConversation({ goal: "Talk." }));
  assert.ok(!startsConversation({ goal: "Talk.", conversationId: "one" }));
  assert.ok(!startsConversation({ goal: "Talk.", requestCode: "code" }));
});
