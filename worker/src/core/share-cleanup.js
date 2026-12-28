import { LIMITS } from "./limits.js";

/** @typedef {import("./log.js").Context} Context */

/**
 * Deletes what nobody has approved in a conversation where nothing can be shared any more, with the
 * requests for it. What was approved stays as long as the messages.
 * @param {Context} context
 * @param {string} conversationId
 */
export function dropUnsharedText({ sql }, conversationId) {
  sql.exec("DELETE FROM share_requests WHERE conversation_id = ?", conversationId);
  sql.exec("DELETE FROM shares WHERE conversation_id = ? AND status = 'proposed'", conversationId);
}

/**
 * Deletes what a chat drafted along with someone's brief, once that brief is decided or replaced.
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} personId
 */
export function dropBriefShare({ sql }, conversationId, personId) {
  sql.exec(
    `DELETE FROM shares WHERE conversation_id = ? AND person_id = ? AND status = 'proposed'
       AND brief_id IS NOT NULL`,
    conversationId,
    personId,
  );
}

/**
 * Ends what someone's background Claude was waiting to hear, because they have just answered in one
 * way or another.
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} personId
 */
export function settleQuestion({ sql }, conversationId, personId) {
  sql.exec(
    `UPDATE participants SET status = 'active', note = '', next_step = ''
     WHERE conversation_id = ? AND person_id = ? AND status = 'needs_owner'`,
    conversationId,
    personId,
  );
  sql.exec(
    `DELETE FROM share_requests
     WHERE conversation_id = ? AND person_id = ? AND kind = 'asked' AND status = 'open'`,
    conversationId,
    personId,
  );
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
  sql.exec(
    "DELETE FROM share_requests WHERE kind IN ('offered', 'invitation') AND changed_at <= ?",
    oldest,
  );
}
