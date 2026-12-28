import { isGuardRefusal } from "./guard.js";
import { countWakeup, findHold } from "./holds.js";
import { DAY_MS, LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { findPerson, isServerPaused } from "./people.js";
import { createSecret, hashSecret } from "./secrets.js";
import { findSetupStep } from "./setup.js";
import { saveGuardFailure } from "./task-status.js";
import { readWakeSettings } from "./wakeups.js";

/**
 * A notice starts someone's background Claude only to tell their phone that an invitation waits. Its
 * code opens no conversation. It is apart from the setup test, so that a friend's invitation never
 * says anything about whether the task works.
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {Omit<import("./wakeups.js").ClaimedWakeup, "id">} ClaimedNotice
 */

/**
 * Queues one for someone who can get it, at most one a day, whoever invites them.
 * @param {Context} context
 * @param {string} personId
 */
export function queueInvitationNotice(context, personId) {
  if (findSetupStep(context, personId) !== "done") return;
  const { sql, now } = context;
  const [last] = sql
    .exec("SELECT sent_at FROM invitation_notices WHERE person_id = ?", personId)
    .toArray();
  const dueAt = Math.max(now, (last?.sent_at ?? 0) + DAY_MS);
  sql.exec(
    `INSERT INTO invitation_notices (person_id, due_at) VALUES (?, ?)
     ON CONFLICT (person_id) DO UPDATE SET due_at = excluded.due_at`,
    personId,
    dueAt,
  );
}

/**
 * Whether someone still has an invitation to answer, and a background Claude that may start.
 * @param {Context} context
 * @param {string} personId
 */
function isNoticeUseful(context, personId) {
  if (isServerPaused(context) || findPerson(context, personId)?.isPaused) return false;
  if (findSetupStep(context, personId) !== "done") return false;
  const waiting = context.sql.exec(
    `SELECT 1 FROM participants JOIN conversations ON conversations.id = conversation_id
     WHERE person_id = ? AND participants.status = 'invited' AND conversations.status = 'invited'`,
    personId,
  );
  return waiting.toArray().length > 0;
}

/**
 * Takes the notices that are due. Each is tried once: the website shows the invitation either way.
 * @param {Context} context
 * @returns {ClaimedNotice[]}
 */
export function claimInvitationNotices(context) {
  const { sql, now } = context;
  const due = sql
    .exec("SELECT person_id FROM invitation_notices WHERE due_at <= ?", now)
    .toArray()
    .map((row) => /** @type {string} */ (row.person_id));
  return due.flatMap((personId) => {
    const settings = readWakeSettings(context, personId);
    if (settings === null || !isNoticeUseful(context, personId)) {
      sql.exec("UPDATE invitation_notices SET due_at = NULL WHERE person_id = ?", personId);
      return [];
    }
    const hold = findHold(context, personId);
    if (hold !== null) {
      sql.exec(
        "UPDATE invitation_notices SET due_at = ? WHERE person_id = ?",
        hold.until,
        personId,
      );
      return [];
    }
    const turnCode = createSecret();
    sql.exec(
      `UPDATE invitation_notices SET due_at = NULL, sent_at = ?, code_hash = ? WHERE person_id = ?`,
      now,
      hashSecret(turnCode),
      personId,
    );
    countWakeup(context, personId);
    recordInLog(context, { personId, via: "server" }, "notify_of_invitation");
    return [{ personId, ...settings, turnCode }];
  });
}

/**
 * What a code shows if it came with a notice: that its owner should hear of an invitation, as long
 * as the other tools are locked. Each works once.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string, guardAnswer: string }} input
 * @returns {"not_a_notice" | "notify" | "unguarded"}
 */
export function answerInvitationNotice(context, actor, { code, guardAnswer }) {
  const { sql, now } = context;
  const used = sql
    .exec(
      `UPDATE invitation_notices SET code_hash = NULL
       WHERE person_id = ? AND code_hash = ? AND sent_at > ? RETURNING person_id`,
      actor.personId,
      hashSecret(code),
      now - LIMITS.turnStartMs,
    )
    .toArray();
  if (used.length === 0) return "not_a_notice";
  if (!isGuardRefusal(guardAnswer)) {
    saveGuardFailure(context, actor.personId);
    recordInLog(context, actor, "miss_guard");
    return "unguarded";
  }
  // An off switch may have been turned on since it started, or the invitation answered.
  return isNoticeUseful(context, actor.personId) ? "notify" : "not_a_notice";
}
