import { CONTENT_COLUMNS, encryptContent } from "./content.js";
import { ENCRYPTED_MARK } from "./encryption.js";

/**
 * Texts stored readable, by a version of the server from before encryption. They can come back:
 * a deploy that fails puts the version before in charge for a while.
 * @typedef {import("./log.js").Context} Context
 */

const isReadable = (/** @type {string} */ column) =>
  `${column} <> '' AND substr(${column}, 1, ${ENCRYPTED_MARK.length}) <> ?`;

/**
 * Whether any text of a conversation is encrypted, so it has had a key.
 * @param {Context} context
 * @param {string} conversationId
 */
const hasEncryptedText = ({ sql }, conversationId) =>
  CONTENT_COLUMNS.some(
    ({ table, column, conversation }) =>
      sql
        .exec(
          `SELECT 1 FROM ${table} WHERE ${conversation} = ? AND substr(${column}, 1, ?) = ? LIMIT 1`,
          conversationId,
          ENCRYPTED_MARK.length,
          ENCRYPTED_MARK,
        )
        .toArray().length > 0,
  );

/**
 * Conversations that have never had a key. One that has gets no other, even if its key can't be
 * found now, because a new one would lose what the first one opens.
 * @param {Context} context
 * @returns {string[]}
 */
export function listConversationsWithoutKey(context) {
  return context.sql
    .exec("SELECT id FROM conversations")
    .toArray()
    .map(({ id }) => id)
    .filter((id) => context.findKey(id) === null && !hasEncryptedText(context, id));
}

/**
 * Encrypts every readable text whose conversation has a key.
 * @param {Context} context
 */
export function encryptReadableContent(context) {
  const { sql, findKey } = context;
  for (const { table, column, conversation, owner } of CONTENT_COLUMNS) {
    const rows = sql
      .exec(
        `SELECT rowid AS row, ${conversation} AS conversation_id, ${owner} AS owner_id,
           ${column} AS text FROM ${table} WHERE ${isReadable(column)}`,
        ENCRYPTED_MARK,
      )
      .toArray();
    for (const { row, conversation_id: conversationId, owner_id: ownerId, text } of rows) {
      if (findKey(conversationId) === null) continue;
      const encrypted = encryptContent(context, { conversationId, column, ownerId }, text);
      sql.exec(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`, encrypted, row);
    }
  }
}
