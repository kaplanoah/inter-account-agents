import test from "node:test";
import assert from "node:assert/strict";
import { findNextDueTime } from "../worker/src/core/housekeeping.js";
import {
  claimInvitationNotices,
  findNextNoticeTime,
  recordNoticeResult,
} from "../worker/src/core/invitation-notices.js";
import { countWakeup } from "../worker/src/core/holds.js";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { createTestServer, finishSetup } from "./test-server.js";

/** Ada, who invites, and Sam, who hears of it once they are set up. */
function createInviter({ isSamReady = true } = {}) {
  const server = createTestServer();
  const { ada, context } = server;
  const sam = server.invite("Sam", "github:2");
  finishSetup(server, ada);
  if (isSamReady) finishSetup(server, sam);
  return {
    server,
    ada,
    sam,
    invite: () => {
      const draft = { friendId: sam, topic: "A secret plan", goal: "Agree." };
      const { id: briefId, conversationId } = server.run(ada, "chat", "proposeBrief", draft);
      server.run(ada, "page", "approveBrief", { briefId });
      return conversationId;
    },
    claim: () => claimInvitationNotices(context),
    isDue: () => (findNextNoticeTime(context) ?? Infinity) <= context.now,
    /** @param {string} code */
    answer: (code) =>
      server.run(sam, "background", "answerInvitationNotice", {
        code,
        guardAnswer: server.tryLockedTool(sam, code),
      }),
    /** @param {string} conversationId */
    readState: (conversationId) =>
      server.run(ada, "page", "readConversation", { conversationId }).state,
  };
}

test("an invitation starts the other person's background Claude once, to say who sent it", () => {
  const { server, ada, sam, invite, claim, isDue, answer } = createInviter();
  server.run(ada, "chat", "proposeBrief", { friendId: sam, topic: "Draft", goal: "Agree." });
  assert.equal(isDue(), false, "a draft tells nobody");
  const conversationId = invite();
  assert.ok(isDue());
  assert.equal(findNextDueTime(server.context), server.context.now);
  const [notice, ...others] = claim();
  assert.equal(notice.personId, sam);
  assert.deepEqual([others, claim()], [[], []]);
  recordNoticeResult(server.context, notice, "sent");
  const { turnCode: code } = notice;
  assert.equal(server.refuse(ada, "background", "startGuardCheck", { code }), "turn_over");
  assert.deepEqual(answer(code), { isLocked: true, conversationId, inviterName: "Ada" });
  assert.equal(server.refuse(sam, "background", "startGuardCheck", { code }), "turn_over", "once");
  server.passTime(LIMITS.noticeRetryMs);
  assert.deepEqual(claim(), [], "nobody hears of it twice");
});

test("its code opens no conversation, and is kept only as a hash", () => {
  const { server, sam, invite, claim } = createInviter();
  invite();
  const [{ turnCode: code }] = claim();
  const guardAnswer = server.tryLockedTool(sam, code);
  assert.equal(server.refuse(sam, "background", "openTurn", { code, guardAnswer }), "turn_over");
  const kept = JSON.stringify(server.sql.exec("SELECT * FROM invitation_notices").toArray());
  assert.ok(!kept.includes(code));
});

test("there are at most three a day, also when the invitations are deleted", () => {
  const { server, ada, invite, claim, isDue } = createInviter();
  for (let count = 0; count < LIMITS.invitationNoticesPerPersonPerDay; count += 1) {
    const conversationId = invite();
    assert.equal(claim().length, 1);
    server.run(ada, "page", "deleteConversation", { conversationId });
  }
  invite();
  assert.deepEqual(claim(), []);
  assert.equal(isDue(), false, "it waits without trying all the time");
  server.passTime(DAY_MS);
  assert.equal(claim().length, 1);
});

test("it counts toward the daily limit of starts, and waits for it", () => {
  const { server, sam, invite, claim, isDue } = createInviter();
  const countStarts = () =>
    server.sql.exec("SELECT 1 FROM wakeup_counts WHERE person_id = ?", sam).toArray().length;
  const before = countStarts();
  invite();
  claim();
  assert.equal(countStarts(), before + 1);
  while (countStarts() < LIMITS.wakeupsPerPersonPerDay) countWakeup(server.context, sam);
  invite();
  assert.deepEqual(claim(), []);
  assert.equal(isDue(), false);
});

test("an answered invitation tells nobody, also when the run has started", () => {
  const { server, sam, invite, claim, isDue } = createInviter();
  server.run(sam, "page", "stopConversation", { conversationId: invite() });
  assert.deepEqual([claim(), isDue()], [[], false]);
  const conversationId = invite();
  const [{ turnCode: code }] = claim();
  server.run(sam, "page", "stopConversation", { conversationId });
  assert.equal(server.refuse(sam, "background", "startGuardCheck", { code }), "turn_over");
});

test("someone who can't be notified yet is told once they can, and the sender knows", () => {
  const early = createInviter({ isSamReady: false });
  const first = early.invite();
  assert.deepEqual([early.claim(), early.isDue()], [[], false]);
  assert.equal(early.readState(first), "friend_to_tell");
  finishSetup(early.server, early.sam);
  assert.equal(early.readState(first), "waiting_for_approval");
  assert.equal(early.claim().length, 1);

  const { server, ada, sam, invite, claim, isDue, readState } = createInviter();
  server.run(sam, "page", "pause");
  const second = invite();
  assert.deepEqual([claim(), isDue()], [[], false]);
  assert.equal(readState(second), "friend_to_tell");
  server.run(sam, "page", "unpause");
  server.run(ada, "page", "setServerPaused", { isPaused: true });
  assert.deepEqual([claim(), isDue()], [[], false]);
  server.run(ada, "page", "setServerPaused", { isPaused: false });
  assert.equal(claim().length, 1);
});

test("an off switch stops a run that has started", () => {
  const { server, sam, invite, claim } = createInviter();
  invite();
  const [{ turnCode: code }] = claim();
  server.run(sam, "page", "pause");
  assert.equal(server.refuse(sam, "background", "startGuardCheck", { code }), "paused");
});

test("a start that fails is tried again a few times, then the sender is told to say so", () => {
  const { server, sam, invite, claim, readState } = createInviter();
  const conversationId = invite();
  for (let count = 0; count < LIMITS.maxNoticeAttempts; count += 1) {
    const [notice] = claim();
    recordNoticeResult(server.context, notice, "unclear");
    assert.deepEqual(claim(), []);
    assert.equal(readState(conversationId), "waiting_for_approval");
    server.passTime(LIMITS.noticeRetryMs);
  }
  assert.deepEqual(claim(), []);
  assert.equal(readState(conversationId), "friend_to_tell");
  assert.equal(server.run(sam, "page", "readOverview").setupStep, "done");
});

test("a start that Claude turns away waits as long as it says, or ends", () => {
  const { server, invite, claim, readState } = createInviter();
  const conversationId = invite();
  const [notice] = claim();
  recordNoticeResult(server.context, notice, { retryAfterMs: 1000 });
  server.passTime(1000);
  const [again] = claim();
  recordNoticeResult(server.context, again, "refused");
  assert.equal(readState(conversationId), "friend_to_tell");
  server.passTime(LIMITS.noticeRetryMs);
  assert.deepEqual(claim(), []);
});

test("a run that comes too late, or whose lock fails, tells nothing", () => {
  const { server, sam, invite, claim, readState } = createInviter();
  invite();
  const [{ turnCode: late }] = claim();
  server.passTime(LIMITS.turnStartMs);
  assert.equal(server.refuse(sam, "background", "startGuardCheck", { code: late }), "turn_over");

  const conversationId = invite();
  const [{ turnCode: code }] = claim();
  server.tryLockedTool(sam, code);
  const answer = server.run(sam, "background", "answerInvitationNotice", {
    code,
    guardAnswer: "[]",
  });
  assert.deepEqual(answer, { isLocked: false });
  assert.equal(server.run(sam, "page", "readOverview").setupStep, "fix_guard");
  assert.equal(readState(conversationId), "friend_to_tell");
  assert.deepEqual(claim(), []);
});
