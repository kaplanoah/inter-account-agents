import { endLinkTurnsOf } from "../link/link-turns.js";
import { countWakeup, endHold, findHold, forgetHold, holdTask } from "./holds.js";
import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { findPerson, isServerPaused } from "./people.js";
import { endSleep } from "./questions.js";
import { forgetTaskStatus, saveGuardFailure, saveTaskStatus } from "./task-status.js";
import { startTurn } from "./turn-codes.js";
import { endMissedWait, wakeWaitingChat } from "./waits.js";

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
  const hold = findHold(context, personId);
  const dueAt = Math.max(
    now,
    hold?.until ?? 0,
    turn === undefined ? 0 : Math.min(turn.expires_at, turn.last_seen_at + LIMITS.turnSilenceMs),
  );
  sql.exec(
    `INSERT INTO wakeups (person_id, conversation_id, status, is_for_messages_only, due_at)
     VALUES (?, ?, 'waiting', ?, ?)
     ON CONFLICT (person_id, conversation_id) WHERE status = 'waiting' DO UPDATE SET
       is_for_messages_only = MIN(is_for_messages_only, excluded.is_for_messages_only),
       due_at = MIN(due_at, excluded.due_at)`,
    personId,
    conversationId,
    isForMessagesOnly ? 1 : 0,
    dueAt,
  );
}

/**
 * Queues a turn to start over in a new chat, once whatever cut it short allows.
 * @param {Context} context
 * @param {string} personId
 * @param {string} conversationId
 */
export function restartTurn(context, personId, conversationId) {
  // A new row, so that Claude's late answer to the start that was cut short can't mark it as sent.
  context.sql.exec(
    "DELETE FROM wakeups WHERE status = 'waiting' AND person_id = ? AND conversation_id = ?",
    personId,
    conversationId,
  );
  queueWakeup(context, personId, conversationId, { isForMessagesOnly: false });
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
 * Takes the wake-ups that are due. A chat that waits for one gets its turn back, and each of the
 * others gets a one-time turn code for a new chat. A claimed wake-up is tried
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
       WHERE status = 'waiting' AND due_at <= ?
         AND NOT EXISTS (SELECT 1 FROM guard_failures
           WHERE guard_failures.person_id = wakeups.person_id)
       ORDER BY due_at, id`,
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
    const side = { conversationId, personId };
    const waitUntil = endMissedWait(context, side) ?? findHold(context, personId)?.until;
    if (waitUntil !== undefined) {
      sql.exec("UPDATE wakeups SET due_at = ? WHERE id = ?", waitUntil, id);
      continue;
    }
    if (wakeWaitingChat(context, side)) {
      // Opening the turn settles this wake-up. Until then it stays, in case the chat doesn't.
      sql.exec("UPDATE wakeups SET due_at = ? WHERE id = ?", now + LIMITS.turnSilenceMs, id);
      countWakeup(context, personId);
      recordInLog(context, { personId, via: "server" }, "wake_waiting_chat", { conversationId });
      continue;
    }
    if (wakeup.attempts >= LIMITS.maxWakeupAttempts) {
      failWakeup(context, id);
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
 * Puts a wake-up that didn't start off until later. It is never dropped, so the conversation goes
 * on by itself once the task works again.
 * @param {Context} context
 * @param {number} wakeupId
 * @param {"resting" | "broken"} reason
 * @param {number | null} [retryAfterMs]
 */
function holdWakeup(context, wakeupId, reason, retryAfterMs) {
  const [wakeup] = context.sql
    .exec("SELECT * FROM wakeups WHERE id = ? AND status = 'waiting'", wakeupId)
    .toArray();
  if (wakeup === undefined) return;
  context.sql.exec(
    "DELETE FROM turns WHERE person_id = ? AND conversation_id = ?",
    wakeup.person_id,
    wakeup.conversation_id,
  );
  if (reason === "broken") saveTaskStatus(context, wakeup.person_id, "refused");
  holdTask(context, wakeup.person_id, reason, retryAfterMs);
  context.sql.exec(
    "UPDATE wakeups SET attempts = 0, due_at = ? WHERE id = ?",
    findHold(context, wakeup.person_id)?.until ?? context.now,
    wakeupId,
  );
}

/**
 * Holds a wake-up that can't work, such as one with a revoked key, and tells its owner.
 * @param {Context} context
 * @param {number} wakeupId
 */
export const failWakeup = (context, wakeupId) => holdWakeup(context, wakeupId, "broken");

/**
 * Holds a wake-up that Claude turned away because a limit was reached.
 * @param {Context} context
 * @param {number} wakeupId
 * @param {number | null} retryAfterMs
 */
export const postponeWakeup = (context, wakeupId, retryAfterMs) =>
  holdWakeup(context, wakeupId, "resting", retryAfterMs);

/**
 * Ends the turn of a session whose other tools aren't locked. The conversation waits, and nothing
 * starts that task again until its owner's own test shows that they are.
 * @param {Context} context
 * @param {string} personId
 * @param {string} conversationId
 */
export function holdUnguardedTask(context, personId, conversationId) {
  context.sql.exec(
    "DELETE FROM turns WHERE person_id = ? AND conversation_id = ?",
    personId,
    conversationId,
  );
  holdUnguardedTasks(context, personId);
  restartTurn(context, personId, conversationId);
}

/**
 * Stops someone's background Claude everywhere, because its other tools aren't locked.
 * @param {Context} context
 * @param {string} personId
 */
export function holdUnguardedTasks(context, personId) {
  endSleep(context, personId);
  endLinkTurnsOf(context, personId);
  saveGuardFailure(context, personId);
  holdTask(context, personId, "broken");
}

/**
 * Records that someone's task works, and lets the turns that were waiting for it start.
 * @param {Context} context
 * @param {string} personId
 */
export function resumeTask(context, personId) {
  saveTaskStatus(context, personId, "works");
  if (!endHold(context, personId)) return;
  context.sql.exec(
    `UPDATE wakeups SET due_at = ? WHERE status = 'waiting' AND person_id = ? AND NOT EXISTS (
       SELECT 1 FROM turns WHERE turns.person_id = wakeups.person_id
         AND turns.conversation_id = wakeups.conversation_id)`,
    context.now,
    personId,
  );
}

/**
 * Queues a turn in each conversation where it is someone's move, or their report is still missing.
 * Nobody could be woken while they had no background Claude. A session that is open now takes its own
 * turn.
 * @param {Context} context
 * @param {string} personId
 */
export function queueMissedTurns(context, personId) {
  const waiting = context.sql
    .exec(
      `SELECT conversation_id FROM participants JOIN conversations ON conversations.id = conversation_id
       WHERE person_id = ?1 AND participants.status = 'active'
         AND (conversations.status = 'closing' OR conversations.status = 'open' AND COALESCE(
           (SELECT sender_id <> ?1 FROM messages WHERE messages.conversation_id = conversations.id
              ORDER BY number DESC LIMIT 1),
           created_by = ?1)
           AND NOT EXISTS (SELECT 1 FROM reports WHERE reports.person_id = ?1
             AND reports.conversation_id = conversations.id AND note <> ''
             AND last_message >= (SELECT COALESCE(MAX(number), 0) FROM messages
               WHERE messages.conversation_id = conversations.id)))
         AND NOT EXISTS (SELECT 1 FROM turns WHERE turns.person_id = ?1
           AND turns.conversation_id = conversations.id AND expires_at > ?2)`,
      personId,
      context.now,
    )
    .toArray();
  for (const { conversation_id: conversationId } of waiting) {
    queueWakeup(context, personId, conversationId, { isForMessagesOnly: false });
  }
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
  endSleep(context, actor.personId);
  endLinkTurnsOf(context, actor.personId);
  forgetTaskStatus(context, actor.personId);
  forgetHold(context, actor.personId);
  recordInLog(context, actor, "forget_wake_settings");
}
