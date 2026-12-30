import { DAY_MS, HOUR_MS, LIMITS } from "./limits.js";
import { RuleError } from "./rule-error.js";

/**
 * How fast one person's side may send, in all their conversations and every way of sending together.
 * It counts from the log, so deleting a conversation doesn't give its messages back.
 * @typedef {import("./log.js").Context} Context
 */

const SEND_LIMITS = [
  { most: LIMITS.messagesPerPersonPerHour, windowMs: HOUR_MS, period: "hour" },
  { most: LIMITS.messagesPerPersonPerDay, windowMs: DAY_MS, period: "day" },
];

/**
 * The limit that leaves someone fewer than `room` messages, and when they have that many again. Null
 * if they do now.
 * @param {Context} context
 * @param {string} personId
 * @param {number} [room]
 */
export function findSendLimit({ sql, now }, personId, room = 1) {
  /** @type {{ until: number, most: number, period: string } | null} */
  let reached = null;
  for (const { most, windowMs, period } of SEND_LIMITS) {
    const [oldestCounted] = sql
      .exec(
        `SELECT at FROM log WHERE person_id = ? AND action = 'send_message' AND at > ?
         ORDER BY at DESC LIMIT 1 OFFSET ?`,
        personId,
        now - windowMs,
        most - room,
      )
      .toArray();
    if (oldestCounted === undefined) continue;
    const until = oldestCounted.at + windowMs;
    if (reached === null || until > reached.until) reached = { until, most, period };
  }
  return reached;
}

/** @param {number} milliseconds */
function describeWait(milliseconds) {
  const [count, unit] =
    milliseconds > HOUR_MS
      ? [Math.ceil(milliseconds / HOUR_MS), "hour"]
      : [Math.ceil(milliseconds / 60_000), "minute"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/**
 * @param {Context} context
 * @param {string} personId
 */
export function requireSendAllowed(context, personId) {
  const limit = findSendLimit(context, personId);
  if (limit === null) return;
  throw new RuleError(
    "sending_limit",
    `Your side has sent ${limit.most} messages in the last ${limit.period}, which is the most the server allows. Nothing was sent.`,
    `Send it again in ${describeWait(limit.until - context.now)}. The conversation stays open.`,
  );
}

/**
 * Whether the limit refused someone's background Claude a message since a turn opened. The refusal in
 * the log can be a little older, because the same one is recorded only once in a while.
 * @param {Context} context
 * @param {string} personId
 * @param {number} openedAt
 */
export function wasTurnRefusedSending({ sql }, personId, openedAt) {
  const refusals = sql
    .exec(
      "SELECT 1 FROM log WHERE person_id = ? AND action = ? AND at > ? LIMIT 1",
      personId,
      "refused_sendTurnMessage_sending_limit",
      openedAt - LIMITS.refusalLogGapMs,
    )
    .toArray();
  return refusals.length > 0;
}
