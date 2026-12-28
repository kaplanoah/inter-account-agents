import test from "node:test";
import assert from "node:assert/strict";
import { GUARD_REFUSAL } from "../worker/src/core/guard.js";
import { countWakeup } from "../worker/src/core/holds.js";
import { findNextDueTime } from "../worker/src/core/housekeeping.js";
import { claimInvitationNotices } from "../worker/src/core/invitation-notices.js";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { createTestServer, finishSetup } from "./test-server.js";

/** Ada, who invites, and Sam, who is set up and hears of it. */
function createInviter({ isSamReady = true } = {}) {
  const server = createTestServer();
  const { ada, context } = server;
  const sam = server.invite("Sam", "github:2");
  finishSetup(server, ada);
  if (isSamReady) finishSetup(server, sam);
  const invite = (from = ada) => {
    const friendAccount = { signInId: "github:2", username: "Sam" };
    const draft = { friendAccount, topic: "A secret plan", goal: "Agree." };
    const { id: briefId, conversationId } = server.run(from, "chat", "proposeBrief", draft);
    server.run(from, "page", "approveBrief", { briefId });
    return conversationId;
  };
  const claim = () => claimInvitationNotices(context);
  const answer = (/** @type {string} */ code, guardAnswer = GUARD_REFUSAL, who = sam) =>
    server.run(who, "background", "answerInvitationNotice", { code, guardAnswer });
  return { server, ada, sam, invite, claim, answer };
}

test("an invitation starts the friend's background Claude once, only to say so", () => {
  const { server, ada, sam, invite, claim, answer } = createInviter();
  server.run(ada, "chat", "proposeBrief", { friendId: sam, topic: "Draft", goal: "Agree." });
  assert.deepEqual(claim(), [], "a draft tells nobody");
  invite();
  assert.ok(findNextDueTime(server.context) <= server.context.now);
  const [{ personId, turnCode: code }, ...others] = claim();
  assert.equal(personId, sam);
  assert.deepEqual([others, claim()], [[], []]);
  assert.equal(
    server.refuse(sam, "background", "openTurn", { code, guardAnswer: GUARD_REFUSAL }),
    "turn_over",
    "it opens no conversation",
  );
  assert.equal(answer(code, GUARD_REFUSAL, ada), "not_a_notice");
  assert.equal(answer(code), "notify");
  assert.equal(answer(code), "not_a_notice", "it works once");
});

test("there is at most one a day, however many invitations and friends", () => {
  const { server, invite, claim } = createInviter();
  const eve = server.invite("Eve", "github:3");
  invite();
  assert.equal(claim().length, 1);
  invite(eve);
  server.passTime(DAY_MS - 1);
  assert.deepEqual(claim(), []);
  server.passTime(1);
  assert.equal(claim().length, 1, "the later invitation gets the next day's");
});

test("nobody hears of an invitation that is answered, or while they are off or not set up", () => {
  const answered = createInviter();
  answered.server.run(answered.sam, "page", "stopConversation", {
    conversationId: answered.invite(),
  });
  assert.deepEqual(answered.claim(), []);

  const paused = createInviter();
  paused.server.run(paused.sam, "page", "pause");
  paused.invite();
  assert.deepEqual(paused.claim(), []);
  assert.ok(findNextDueTime(paused.server.context) > paused.server.context.now, "no spinning");

  const stopped = createInviter();
  stopped.invite();
  stopped.server.run(stopped.ada, "page", "setServerPaused", { isPaused: true });
  assert.deepEqual(stopped.claim(), []);

  const early = createInviter({ isSamReady: false });
  early.invite();
  assert.deepEqual(early.claim(), []);
});

test("a run that already started says nothing once it isn't wanted", () => {
  const paused = createInviter();
  paused.invite();
  const [{ turnCode: pausedCode }] = paused.claim();
  paused.server.run(paused.sam, "page", "pause");
  assert.equal(paused.answer(pausedCode), "not_a_notice");

  const answered = createInviter();
  const conversationId = answered.invite();
  const [{ turnCode }] = answered.claim();
  answered.server.run(answered.sam, "page", "stopConversation", { conversationId });
  assert.equal(answered.answer(turnCode), "not_a_notice");
});

test("it counts toward the daily limit, and waits for it", () => {
  const { server, sam, invite, claim } = createInviter();
  const counted = "SELECT 1 FROM wakeup_counts WHERE person_id = ?";
  const before = server.sql.exec(counted, sam).toArray().length;
  invite();
  claim();
  assert.equal(server.sql.exec(counted, sam).toArray().length, before + 1);

  const busy = createInviter();
  for (let count = 0; count < LIMITS.wakeupsPerPersonPerDay; count += 1) {
    countWakeup(busy.server.context, busy.sam);
  }
  busy.invite();
  assert.deepEqual(busy.claim(), []);
  assert.ok(findNextDueTime(busy.server.context) > busy.server.context.now, "no spinning");
  busy.server.passTime(DAY_MS);
  assert.equal(busy.claim().length, 1);
});

test("a notice that fails says nothing about whether the task works", () => {
  const { server, sam, invite, claim, answer } = createInviter();
  invite();
  const [{ turnCode: code }] = claim();
  server.passTime(LIMITS.turnStartMs);
  assert.equal(answer(code), "not_a_notice", "too late");
  assert.equal(server.run(sam, "page", "readOverview").setupStep, "done");
});

test("a run whose tools aren't locked stops later ones, and has to be fixed", () => {
  const { server, sam, invite, claim, answer } = createInviter();
  invite();
  const [{ turnCode: code }] = claim();
  assert.equal(answer(code, "[]"), "unguarded");
  assert.equal(server.run(sam, "page", "readOverview").setupStep, "fix_guard");
});

test("its code is kept only as a hash", () => {
  const { server, invite, claim } = createInviter();
  invite();
  const [{ turnCode }] = claim();
  const kept = JSON.stringify(server.sql.exec("SELECT * FROM invitation_notices").toArray());
  assert.ok(!kept.includes(turnCode));
});

test("nothing of it stays once someone is removed", () => {
  const { server, ada, sam, invite } = createInviter();
  invite();
  server.run(ada, "page", "removePerson", { personId: sam });
  const kept = server.sql.exec("SELECT 1 FROM invitation_notices").toArray();
  assert.deepEqual(kept, []);
});
