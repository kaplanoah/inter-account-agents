import { addAlert } from "./alerts.js";
import { DAY_MS, LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { findPerson, isServerPaused } from "./people.js";
import { forgetTaskStatus, saveTaskStatus } from "./task-status.js";
import { startTurn } from "./turn-codes.js";

/**
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {{ id: number, personId: string, fireUrl: string, sealedKey: string, turnCode: string }} ClaimedWakeup
 */

/**
 * @param {Context} context
 * @param {string} personId
 */
export function readWakeSettings({ sql }, personId) {
  const [row] = sql.exec("SELECT * FROM wake_settings WHERE person_id = ?", personId).toArray();
  if (row === undefined) return null;
  return {
    fireUrl: /** @type {string} */ (row.fire_url),
    sealedKey: /** @type {string} */ (row.sealed_key),
  };
}

/**
 * @param {Context} context
 * @param {string} personId
 */
export const hasWakeSettings = (context, personId) => readWakeSettings(context, personId) !== null;

/**
 * Queues one wake-up for someone's background Claude. While a session of theirs is still busy with
 * the conversation, it gets the chance to pick the message up before a new one starts.
 * @param {Context} context
 * @param {string} personId
 * @param {string} conversationId
 * @param {{ isForMessagesOnly: boolean }} reason
 */
export function queueWakeup(context, personId, conversationId, { isForMessagesOnly }) {
  const { sql, now } = context;
  if (!hasWakeSettings(context, personId)) {
    addAlert(context, personId, "message");
    return;
  }
  const [turn] = sql
    .exec(
      `SELECT last_seen_at, expires_at FROM turns
       WHERE person_id = ? AND conversation_id = ? AND expires_at > ?`,
      personId,
      conversationId,
      now,
    )
    .toArray();
  const dueAt =
    turn === undefined ? now : Math.min(turn.expires_at, turn.last_seen_at + LIMITS.turnSilenceMs);
  sql.exec(
    `INSERT INTO wakeups (person_id, conversation_id, status, is_for_messages_only, due_at)
     VALUES (?, ?, 'waiting', ?, ?)
     ON CONFLICT (person_id, conversation_id) WHERE status = 'waiting' DO UPDATE SET
       is_for_messages_only = MIN(is_for_messages_only, excluded.is_for_messages_only),
       due_at = MIN(due_at, excluded.due_at)`,
    personId,
    conversationId,
    isForMessagesOnly ? 1 : 0,
    Math.max(now, dueAt),
  );
}

/**
 * Whether a queued wake-up still has a point.
 * @param {Context} context
 * @param {import("./schema.js").Row} wakeup
 */
function isStillNeeded({ sql, now }, wakeup) {
  const [side] = sql
    .exec(
      `SELECT participants.status, background_read_to, conversations.status AS conversation_status,
         EXISTS (SELECT 1 FROM briefs WHERE briefs.conversation_id = conversations.id
           AND briefs.person_id = participants.person_id
           AND briefs.status = 'approved' AND ends_at > ?) AS has_brief,
         (SELECT MAX(number) FROM messages WHERE messages.conversation_id = conversations.id
           AND sender_id <> participants.person_id) AS newest
       FROM participants JOIN conversations ON conversations.id = conversation_id
       WHERE conversation_id = ? AND person_id = ?`,
      now,
      wakeup.conversation_id,
      wakeup.person_id,
    )
    .toArray();
  if (side?.status !== "active" || !side.has_brief) return false;
  if (!["open", "closing"].includes(side.conversation_status)) return false;
  return wakeup.is_for_messages_only === 0 || side.newest > side.background_read_to;
}

/**
 * When someone may next be woken: now, or once their oldest of today's wake-ups is a day old.
 * @param {Context} context
 * @param {string} personId
 */
export function findNextAllowedWakeup({ sql, now }, personId) {
  const sentToday = sql
    .exec(
      "SELECT sent_at FROM wakeup_counts WHERE person_id = ? AND sent_at > ? ORDER BY sent_at DESC",
      personId,
      now - DAY_MS,
    )
    .toArray();
  const oldestCounted = sentToday[LIMITS.wakeupsPerPersonPerDay - 1];
  return oldestCounted === undefined ? now : oldestCounted.sent_at + DAY_MS;
}

/**
 * Counts one start toward the daily limit.
 * @param {Context} context
 * @param {string} personId
 */
export function countWakeup({ sql, now }, personId) {
  sql.exec("INSERT INTO wakeup_counts (person_id, sent_at) VALUES (?, ?)", personId, now);
}

/**
 * Takes the wake-ups that are due and gives each a one-time turn code. A claimed wake-up is tried
 * again later unless it is reported sent.
 * @param {Context} context
 * @returns {ClaimedWakeup[]}
 */
export function claimWakeups(context) {
  const { sql, now } = context;
  if (isServerPaused(context)) return [];
  const due = sql
    .exec(
      `SELECT wakeups.*, fire_url, sealed_key FROM wakeups JOIN wake_settings USING (person_id)
       WHERE status = 'waiting' AND due_at <= ? ORDER BY due_at, id`,
      now,
    )
    .toArray();
  /** @type {ClaimedWakeup[]} */
  const claimed = [];
  for (const wakeup of due) {
    const { id, person_id: personId, conversation_id: conversationId } = wakeup;
    if (findPerson(context, personId)?.isPaused) continue;
    if (!isStillNeeded(context, wakeup)) {
      sql.exec("DELETE FROM wakeups WHERE id = ?", id);
      continue;
    }
    if (wakeup.attempts >= LIMITS.maxWakeupAttempts) {
      failWakeup(context, id);
      continue;
    }
    const allowedAt = findNextAllowedWakeup(context, personId);
    if (allowedAt > now) {
      sql.exec("UPDATE wakeups SET due_at = ? WHERE id = ?", allowedAt, id);
      addAlert(context, personId, "limit");
      continue;
    }
    sql.exec(
      "UPDATE wakeups SET attempts = attempts + 1, due_at = ? WHERE id = ?",
      now + LIMITS.deliveryLeaseMs * 2 ** wakeup.attempts,
      id,
    );
    // Counted before it is sent, so failed and repeated attempts can't pass the daily limit.
    countWakeup(context, personId);
    claimed.push({
      id,
      personId,
      fireUrl: wakeup.fire_url,
      sealedKey: wakeup.sealed_key,
      turnCode: startTurn(context, personId, conversationId),
    });
    recordInLog(context, { personId, via: "server" }, "wake", { conversationId });
  }
  return claimed;
}

/**
 * @param {Context} context
 * @param {number} wakeupId
 */
export function finishWakeup({ sql }, wakeupId) {
  sql.exec("UPDATE wakeups SET status = 'sent' WHERE id = ? AND status = 'waiting'", wakeupId);
}

/**
 * Gives up on a wake-up that can't work, such as one with a revoked key, and tells its owner.
 * @param {Context} context
 * @param {number} wakeupId
 */
export function failWakeup(context, wakeupId) {
  const [wakeup] = context.sql
    .exec("DELETE FROM wakeups WHERE id = ? RETURNING person_id, conversation_id", wakeupId)
    .toArray();
  if (wakeup === undefined) return;
  context.sql.exec(
    "DELETE FROM turns WHERE person_id = ? AND conversation_id = ?",
    wakeup.person_id,
    wakeup.conversation_id,
  );
  saveTaskStatus(context, wakeup.person_id, "refused");
  addAlert(context, wakeup.person_id, "wake_failed");
}

/**
 * Postpones a wake-up Claude is too busy for.
 * @param {Context} context
 * @param {number} wakeupId
 * @param {number} retryAfterMs
 */
export function postponeWakeup({ sql, now }, wakeupId, retryAfterMs) {
  sql.exec("UPDATE wakeups SET due_at = ? WHERE id = ?", now + retryAfterMs, wakeupId);
}

/**
 * Where someone's background Claude is woken. The key arrives already encrypted.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ fireUrl: string, sealedKey: string }} input
 */
export function saveWakeSettings(context, actor, { fireUrl, sealedKey }) {
  context.sql.exec(
    "INSERT OR REPLACE INTO wake_settings (person_id, fire_url, sealed_key) VALUES (?, ?, ?)",
    actor.personId,
    fireUrl,
    sealedKey,
  );
  forgetTaskStatus(context, actor.personId);
  recordInLog(context, actor, "save_wake_settings");
}

/**
 * @param {Context} context
 * @param {Actor} actor
 */
export function forgetWakeSettings(context, actor) {
  for (const table of ["wake_settings", "turns"]) {
    context.sql.exec(`DELETE FROM ${table} WHERE person_id = ?`, actor.personId);
  }
  context.sql.exec(
    "DELETE FROM wakeups WHERE person_id = ? AND status = 'waiting'",
    actor.personId,
  );
  forgetTaskStatus(context, actor.personId);
  recordInLog(context, actor, "forget_wake_settings");
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ channel: string | null }} input
 */
export function saveAlertChannel(context, actor, { channel }) {
  if (channel === null) {
    context.sql.exec("DELETE FROM alert_settings WHERE person_id = ?", actor.personId);
    context.sql.exec("DELETE FROM alerts WHERE person_id = ?", actor.personId);
  } else {
    context.sql.exec(
      "INSERT OR REPLACE INTO alert_settings (person_id, channel) VALUES (?, ?)",
      actor.personId,
      channel,
    );
  }
  recordInLog(context, actor, "save_alert_channel");
}
