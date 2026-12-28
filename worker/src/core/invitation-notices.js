import { passesCheck } from "./guard.js";
import { countWakeup, findHold } from "./holds.js";
import { DAY_MS, LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { findPerson, isServerPaused } from "./people.js";
import { createSecret, hashSecret } from "./secrets.js";
import { findSetupStep } from "./setup.js";
import { saveGuardFailure } from "./task-status.js";
import { readWakeSettings } from "./wakeups.js";

/**
 * A notice starts someone's background Claude only to tell their phone who has invited them. Its code
 * opens no conversation. It is apart from the setup test and from turns, so an invitation someone else
 * sends never says that the task works, and never puts it on hold.
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {{ conversationId: string, personId: string }} Invitation
 * @typedef {Invitation & Omit<import("./wakeups.js").ClaimedWakeup, "id">} ClaimedNotice
 */

/**
 * @param {Context} context
 * @param {Invitation} invitation
 */
export function queueInvitationNotice({ sql, now }, { conversationId, personId }) {
  sql.exec(
    "INSERT OR IGNORE INTO invitation_notices (conversation_id, person_id, due_at) VALUES (?, ?, ?)",
    conversationId,
    personId,
    now,
  );
}

/**
 * Whether someone's background Claude may be started to tell them something.
 * @param {Context} context
 * @param {string} personId
 */
const canBeNotified = (context, personId) =>
  !isServerPaused(context) &&
  findPerson(context, personId)?.isPaused === false &&
  findSetupStep(context, personId) === "done";

/**
 * The notices still to send for invitations nobody has answered. One for someone who can't be
 * notified yet waits until they can.
 * @param {Context} context
 */
function listWaitingNotices(context) {
  return context.sql
    .exec(
      `SELECT invitation_notices.* FROM invitation_notices
         JOIN participants USING (conversation_id, person_id)
         JOIN conversations ON conversations.id = conversation_id
       WHERE due_at IS NOT NULL
         AND participants.status = 'invited' AND conversations.status = 'invited'
       ORDER BY due_at`,
    )
    .toArray()
    .map((row) => ({
      conversationId: /** @type {string} */ (row.conversation_id),
      personId: /** @type {string} */ (row.person_id),
      dueAt: /** @type {number} */ (row.due_at),
      attempts: /** @type {number} */ (row.attempts),
    }))
    .filter(({ personId }) => canBeNotified(context, personId));
}

/**
 * When the next notice is due, or null.
 * @param {Context} context
 */
export const findNextNoticeTime = (context) => listWaitingNotices(context)[0]?.dueAt ?? null;

/**
 * When someone may next hear of an invitation, so that nobody can fill their phone or use up their
 * plan. The log counts, because deleting a conversation doesn't take it back.
 * @param {Context} context
 * @param {string} personId
 */
function findNextAllowedNotice({ sql, now }, personId) {
  const [oldestCounted] = sql
    .exec(
      `SELECT at FROM log WHERE person_id = ? AND action = 'notify_of_invitation' AND at > ?
       ORDER BY at DESC LIMIT 1 OFFSET ?`,
      personId,
      now - DAY_MS,
      LIMITS.invitationNoticesPerPersonPerDay - 1,
    )
    .toArray();
  return oldestCounted === undefined ? now : oldestCounted.at + DAY_MS;
}

/**
 * @param {Context} context
 * @param {Invitation} invitation
 * @param {number | null} dueAt Null to stop trying.
 */
function setDueTime({ sql }, { conversationId, personId }, dueAt) {
  sql.exec(
    "UPDATE invitation_notices SET due_at = ? WHERE conversation_id = ? AND person_id = ?",
    dueAt,
    conversationId,
    personId,
  );
}

/**
 * Takes the notices that are due and gives each a one-time code. A claimed one is tried again later
 * unless it is reported sent.
 * @param {Context} context
 * @returns {ClaimedNotice[]}
 */
export function claimInvitationNotices(context) {
  const { sql, now } = context;
  /** @type {ClaimedNotice[]} */
  const claimed = [];
  for (const { dueAt, attempts, ...invitation } of listWaitingNotices(context)) {
    if (dueAt > now) break;
    const { conversationId, personId } = invitation;
    const settings = readWakeSettings(context, personId);
    if (settings === null || attempts >= LIMITS.maxNoticeAttempts) {
      setDueTime(context, invitation, null);
      continue;
    }
    const allowedAt = Math.max(
      findHold(context, personId)?.until ?? now,
      findNextAllowedNotice(context, personId),
    );
    if (allowedAt > now) {
      setDueTime(context, invitation, allowedAt);
      continue;
    }
    const turnCode = createSecret();
    sql.exec(
      `UPDATE invitation_notices SET attempts = attempts + 1, due_at = ?, started_at = ?, code_hash = ?
       WHERE conversation_id = ? AND person_id = ?`,
      now + LIMITS.noticeRetryMs,
      now,
      hashSecret(turnCode),
      conversationId,
      personId,
    );
    countWakeup(context, personId);
    recordInLog(context, { personId, via: "server" }, "notify_of_invitation", { conversationId });
    claimed.push({ ...invitation, ...settings, turnCode });
  }
  return claimed;
}

/**
 * Records what came of starting a notice. An unclear result is tried again when the claim runs out.
 * @param {Context} context
 * @param {Invitation} invitation
 * @param {import("../delivery.js").WakeResult} result
 */
export function recordNoticeResult(context, invitation, result) {
  if (result === "unclear") return;
  if (result === "sent") markSent(context, invitation);
  else if (result === "refused") setDueTime(context, invitation, null);
  else if (result.retryAfterMs !== null) {
    setDueTime(context, invitation, context.now + result.retryAfterMs);
  }
}

/**
 * @param {Context} context
 * @param {Invitation} invitation
 */
function markSent({ sql }, { conversationId, personId }) {
  sql.exec(
    `UPDATE invitation_notices SET is_sent = 1, due_at = NULL
     WHERE conversation_id = ? AND person_id = ?`,
    conversationId,
    personId,
  );
}

/**
 * The unanswered invitation a code was made for, while it still counts.
 * @param {Context} context
 * @param {string} personId
 * @param {string} code
 */
function findNotice(context, personId, code) {
  const [row] = context.sql
    .exec(
      `SELECT conversation_id, people.name FROM invitation_notices
         JOIN participants USING (conversation_id, person_id)
         JOIN conversations ON conversations.id = conversation_id
         JOIN people ON people.id = created_by
       WHERE person_id = ? AND code_hash = ? AND started_at > ?
         AND participants.status = 'invited' AND conversations.status = 'invited'`,
      personId,
      hashSecret(code),
      context.now - LIMITS.turnStartMs,
    )
    .toArray();
  if (row === undefined || !canBeNotified(context, personId)) return null;
  return {
    conversationId: /** @type {string} */ (row.conversation_id),
    inviterName: /** @type {string} */ (row.name),
  };
}

/**
 * @param {Context} context
 * @param {string} personId
 * @param {string} code
 */
export const isNoticeCode = (context, personId, code) =>
  findNotice(context, personId, code) !== null;

/**
 * What a code shows if it came with a notice: who invited its owner, as long as the other tools are
 * locked. Each works once.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string, guardAnswer: string }} input
 * @returns {null | { isLocked: false } | { isLocked: true, conversationId: string, inviterName: string }}
 */
export function answerInvitationNotice(context, actor, { code, guardAnswer }) {
  const { personId } = actor;
  const notice = findNotice(context, personId, code);
  if (notice === null) return null;
  const { conversationId } = notice;
  const isLocked = passesCheck(context, personId, { code, guardAnswer });
  context.sql.exec(
    "UPDATE invitation_notices SET code_hash = NULL WHERE conversation_id = ? AND person_id = ?",
    conversationId,
    personId,
  );
  if (!isLocked) {
    // It waits until their setup works again.
    context.sql.exec(
      "UPDATE invitation_notices SET is_sent = 0, due_at = ? WHERE conversation_id = ? AND person_id = ?",
      context.now,
      conversationId,
      personId,
    );
    saveGuardFailure(context, personId);
    recordInLog(context, actor, "miss_guard", { conversationId });
    return { isLocked: false };
  }
  // Claude's own answer to the start may have been lost.
  markSent(context, { conversationId, personId });
  return { isLocked: true, ...notice };
}

/**
 * Whether someone has been told of an invitation, or is about to be.
 * @param {Context} context
 * @param {Invitation} invitation
 */
export function isInvitationAnnounced(context, { conversationId, personId }) {
  const [notice] = context.sql
    .exec(
      "SELECT is_sent, due_at FROM invitation_notices WHERE conversation_id = ? AND person_id = ?",
      conversationId,
      personId,
    )
    .toArray();
  if (notice === undefined) return false;
  return notice.is_sent === 1 || (notice.due_at !== null && canBeNotified(context, personId));
}
