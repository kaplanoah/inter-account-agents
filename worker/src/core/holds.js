import { DAY_MS, LIMITS } from "./limits.js";

/**
 * Why someone's background Claude isn't started for a while, and until when. `daily_limit` is this
 * server's own limit. `resting` is Claude's: most often their plan has run out of usage. `broken`
 * is a task that needs fixing, still tried now and then.
 * @typedef {{ reason: "daily_limit" | "resting" | "broken", until: number }} Hold
 * @typedef {import("./log.js").Context} Context
 */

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
 * @param {Context} context
 * @param {string} personId
 */
function readTaskHold({ sql }, personId) {
  const [row] = sql.exec("SELECT * FROM task_holds WHERE person_id = ?", personId).toArray();
  if (row === undefined) return null;
  return {
    reason: /** @type {"resting" | "broken"} */ (row.reason),
    missedTurns: /** @type {number} */ (row.missed_turns),
    retryAt: /** @type {number} */ (row.retry_at),
  };
}

/**
 * @param {Context} context
 * @param {string} personId
 * @returns {Hold | null}
 */
export function findHold(context, personId) {
  const held = readTaskHold(context, personId);
  if (held !== null && held.retryAt > context.now) {
    return { reason: held.reason, until: held.retryAt };
  }
  const allowedAt = findNextAllowedWakeup(context, personId);
  return allowedAt > context.now ? { reason: "daily_limit", until: allowedAt } : null;
}

/**
 * The hold that keeps someone's next turn in one conversation waiting, if there is one.
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} personId
 */
export function findHeldTurn(context, conversationId, personId) {
  const waiting = context.sql
    .exec(
      `SELECT 1 FROM wakeups
       WHERE status = 'waiting' AND conversation_id = ? AND person_id = ? AND due_at > ?`,
      conversationId,
      personId,
      context.now,
    )
    .toArray();
  return waiting.length === 0 ? null : findHold(context, personId);
}

/**
 * Leaves someone's task alone for a while after it couldn't be started or stopped answering, longer
 * each time in a row.
 * @param {Context} context
 * @param {string} personId
 * @param {"resting" | "broken"} reason
 * @param {number | null} [retryAfterMs] How long Claude itself said to wait, if it did.
 * @returns {boolean} Whether this is news to its owner, rather than another miss in a row.
 */
export function holdTask(context, personId, reason, retryAfterMs = null) {
  const before = readTaskHold(context, personId);
  const missedBefore = before?.missedTurns ?? 0;
  const steps = LIMITS.missedTurnRetryMs;
  context.sql.exec(
    `INSERT OR REPLACE INTO task_holds (person_id, reason, missed_turns, retry_at)
     VALUES (?, ?, ?, ?)`,
    personId,
    reason,
    missedBefore + 1,
    context.now + (retryAfterMs ?? steps[Math.min(missedBefore, steps.length - 1)]),
  );
  return before?.reason !== reason;
}

/**
 * Ends a hold early, but still counts its misses, until `forgetHold`.
 * @param {Context} context
 * @param {string} personId
 * @returns {boolean} Whether there was one.
 */
export function endHold({ sql }, personId) {
  return (
    sql
      .exec(
        "UPDATE task_holds SET retry_at = 0 WHERE person_id = ? AND retry_at > 0 RETURNING person_id",
        personId,
      )
      .toArray().length > 0
  );
}

/**
 * @param {Context} context
 * @param {string} personId
 */
export function forgetHold({ sql }, personId) {
  sql.exec("DELETE FROM task_holds WHERE person_id = ?", personId);
}
