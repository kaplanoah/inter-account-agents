import { LIMITS } from "./limits.js";

/** @typedef {import("./log.js").Context} Context */

/**
 * Deletes what someone hadn't approved in a conversation, with the requests for it. What they
 * approved stays as long as the messages.
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} personId
 */
export function dropUnsharedText({ sql }, conversationId, personId) {
  const theirs = "conversation_id = ? AND person_id = ?";
  sql.exec(`DELETE FROM share_requests WHERE ${theirs}`, conversationId, personId);
  sql.exec(`DELETE FROM shares WHERE status = 'proposed' AND ${theirs}`, conversationId, personId);
}

/**
 * Deletes drafts and offers that their owner left alone.
 * @param {Context} context
 */
export function dropOldDrafts({ sql, now }) {
  const oldest = now - LIMITS.draftShareMs;
  sql.exec(
    "DELETE FROM shares WHERE status = 'proposed' AND request_id IS NOT NULL AND changed_at <= ?",
    oldest,
  );
  sql.exec("DELETE FROM share_requests WHERE kind = 'offered' AND changed_at <= ?", oldest);
}
