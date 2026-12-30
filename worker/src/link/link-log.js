import { LIMITS } from "../core/limits.js";

/**
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {"link" | "page" | "server"} LinkVia `link` is the other system, with a correct signature.
 */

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
