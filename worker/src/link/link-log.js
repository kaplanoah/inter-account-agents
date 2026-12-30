import { DAY_MS, HOUR_MS, LIMITS } from "../core/limits.js";
import { LINK_LIMITS } from "./link-limits.js";

/**
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {"link" | "page" | "background" | "server" | "other_owner"} LinkVia `link` is the other system, with a
 *   correct signature, and `other_owner` its owner, signed in only for that.
 */

const COUNTED_WINDOWS = [
  { most: LINK_LIMITS.messagesPerHour, windowMs: HOUR_MS },
  { most: LINK_LIMITS.messagesPerDay, windowMs: DAY_MS },
];

/**
 * Records what happened on a link, never any words.
 * @param {Context} context
 * @param {string} linkId
 * @param {LinkVia} via
 * @param {string} action
 */
export function recordOnLink({ sql, now }, linkId, via, action) {
  sql.exec(
    "INSERT INTO link_log (at, link_id, via, action) VALUES (?, ?, ?, ?)",
    now,
    linkId,
    via,
    action,
  );
}

/**
 * Records a refused message, unless another was recorded a moment ago. Otherwise the other system could
 * use up the rows that the server may change in a day.
 * @param {Context} context
 * @param {string} linkId
 * @param {string} reason
 */
export function recordLinkRefusal(context, linkId, reason) {
  const recent = context.sql
    .exec(
      // Every action that starts with "refused_".
      `SELECT 1 FROM link_log WHERE link_id = ? AND action >= 'refused_' AND action < 'refused\`'
         AND at > ? LIMIT 1`,
      linkId,
      context.now - LIMITS.refusalLogGapMs,
    )
    .toArray();
  if (recent.length === 0) recordOnLink(context, linkId, "link", `refused_${reason}`);
}

/**
 * How long until a link may have one more of something counted here, such as a message that came or one
 * that was sent. Null if it may now.
 * @param {Context} context
 * @param {string} linkId
 * @param {string} action
 */
export function findLimitWait({ sql, now }, linkId, action) {
  const waits = COUNTED_WINDOWS.flatMap(({ most, windowMs }) =>
    sql
      .exec(
        `SELECT at FROM link_log WHERE link_id = ? AND action = ? AND at > ?
         ORDER BY at DESC LIMIT 1 OFFSET ?`,
        linkId,
        action,
        now - windowMs,
        most - 1,
      )
      .toArray()
      .map(({ at }) => at + windowMs - now),
  );
  return waits.length === 0 ? null : Math.max(...waits);
}
