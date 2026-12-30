import { DAY_MS, HOUR_MS, LIMITS } from "./limits.js";
import { RuleError } from "./rule-error.js";
import { findSendLimit } from "./send-limit.js";

/**
 * Why someone's background Claude isn't started for a while, and until when. `hourly_limit` and
 * `daily_limit` are this server's own limits on starts, and `sending_limit` is its limit on messages.
 * `resting` is Claude's: most often their plan has run out of usage. `broken` is a task that needs
 * fixing, still tried now and then.
 * @typedef {{ reason: "hourly_limit" | "daily_limit" | "sending_limit" | "resting" | "broken", until: number }} Hold
 * @typedef {import("./log.js").Context} Context
 */

/** @type {{ reason: "hourly_limit" | "daily_limit", most: number, windowMs: number }[]} */
const START_LIMITS = [
  { reason: "hourly_limit", most: LIMITS.wakeupsPerPersonPerHour, windowMs: HOUR_MS },
  { reason: "daily_limit", most: LIMITS.wakeupsPerPersonPerDay, windowMs: DAY_MS },
];

/**
 * The limit on starts someone has reached, and when their oldest counted start drops out of it. The
 * one that lasts longest, if they have reached both.
 * @param {Context} context
 * @param {string} personId
 * @returns {Hold | null}
 */
function findStartLimit({ sql, now }, personId) {
  /** @type {Hold | null} */
  let reached = null;
  for (const { reason, most, windowMs } of START_LIMITS) {
    const [oldestCounted] = sql
      .exec(
        `SELECT sent_at FROM wakeup_counts WHERE person_id = ? AND sent_at > ?
         ORDER BY sent_at DESC LIMIT 1 OFFSET ?`,
        personId,
        now - windowMs,
        most - 1,
      )
      .toArray();
    if (oldestCounted === undefined) continue;
    const until = oldestCounted.sent_at + windowMs;
    if (reached === null || until > reached.until) reached = { reason, until };
  }
  return reached;
}

/**
 * Throws if someone's background Claude has started as often as it may for now.
 * @param {Context} context
 * @param {string} personId
 * @param {{ whose: string, next: (when: string) => string }} words
 */
export function requireStartAllowed(context, personId, { whose, next }) {
  const limit = findStartLimit(context, personId);
  if (limit === null) return;
  const [count, when] =
    limit.reason === "hourly_limit"
      ? [`${LIMITS.wakeupsPerPersonPerHour} times in the last hour`, "in an hour"]
      : [`${LIMITS.wakeupsPerPersonPerDay} times in the last day`, "tomorrow"];
  throw new RuleError(
    limit.reason,
    `${whose} background Claude has already started ${count}.`,
    next(when),
  );
}

/**
 * Counts one start toward the hourly and the daily limit.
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
  const startLimit = findStartLimit(context, personId);
  if (startLimit !== null) return startLimit;
  // A Claude that can hardly send would use up a start for nothing.
  const sendLimit = findSendLimit(context, personId, LIMITS.messagesFreeToStart);
  return sendLimit === null ? null : { reason: "sending_limit", until: sendLimit.until };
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
