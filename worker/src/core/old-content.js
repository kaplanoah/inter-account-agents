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
 * Conversations that have never had a key. One whose topic is encrypted had one, so it gets no other.
 * @param {Context} context
 * @returns {string[]}
 */
export function listConversationsWithoutKey({ sql, findKey }) {
  return sql
    .exec(`SELECT id FROM conversations WHERE ${isReadable("topic")}`, ENCRYPTED_MARK)
    .toArray()
    .map(({ id }) => id)
    .filter((id) => findKey(id) === null);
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
