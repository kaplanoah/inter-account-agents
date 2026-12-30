import { LIMITS } from "../core/limits.js";
import { LINK_LIMITS } from "./link-limits.js";

/**
 * Deletes what links no longer need: messages whose time is up, ids that can't come again, and old
 * lines of the log.
 * @param {import("../core/log.js").Context} context
 */
export function deleteOldLinkData({ sql, now }) {
  sql.exec("DELETE FROM link_messages WHERE stored_at <= ?", now - LINK_LIMITS.messageLifeMs);
  sql.exec("DELETE FROM link_reports WHERE made_at <= ?", now - LINK_LIMITS.messageLifeMs);
  sql.exec("DELETE FROM link_message_ids WHERE keep_until < ?", now);
  sql.exec("DELETE FROM link_log WHERE at <= ?", now - LIMITS.logLifeMs);
}
