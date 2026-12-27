import { LIMITS } from "./limits.js";

/**
 * Keys to delete, because their conversation is gone or never came to be. They are written down
 * here first, so a failure halfway leaves no key behind. A trigger in `schema.js` adds the key of
 * every conversation that is deleted.
 * @typedef {import("./log.js").Context} Context
 */

/**
 * Notes a key that is about to be made. Unless its conversation starts soon, it goes again.
 * @param {Context} context
 * @param {string} conversationId
 */
export function noteNewKey({ sql, now }, conversationId) {
  sql.exec(
    "INSERT OR REPLACE INTO unused_keys (conversation_id, delete_at) VALUES (?, ?)",
    conversationId,
    now + LIMITS.keyRetryMs,
  );
}

/**
 * @param {Context} context
 * @param {string} conversationId
 */
export function forgetUnusedKey({ sql }, conversationId) {
  sql.exec("DELETE FROM unused_keys WHERE conversation_id = ?", conversationId);
}

/**
 * The keys to delete now.
 * @param {Context} context
 * @returns {string[]}
 */
export function listUnusedKeys({ sql, now }) {
  return sql
    .exec(
      `SELECT conversation_id FROM unused_keys WHERE delete_at <= ? AND NOT EXISTS (
         SELECT 1 FROM conversations WHERE id = conversation_id)`,
      now,
    )
    .toArray()
    .map((row) => row.conversation_id);
}
