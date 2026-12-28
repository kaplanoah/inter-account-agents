import { encryptContent, readContent } from "./content.js";
import { LIMITS } from "./limits.js";
import { createSecret, hashSecret } from "./secrets.js";

/**
 * A pass lets one chat send into one conversation. Only the chat that asked is told it, and it does
 * nothing until its owner approves that chat on the website.
 * @typedef {import("./log.js").Context} Context
 * @typedef {{ id: string, conversationId: string, text: string, askedAt: number }} ChatRequest A
 *   chat waiting for its owner's yes, and the first message it wants to send.
 */

/**
 * @param {string} passId
 * @param {string} conversationId
 */
const placeText = (passId, conversationId) =>
  /** @type {const} */ ({ conversationId, column: "first_message", ownerId: passId });

/**
 * @param {Context} context
 * @param {{ id: string, personId: string, conversationId: string, text: string }} request
 * @returns {string} The pass. It is kept here only as a hash, so it can't be shown again.
 */
export function createPass(context, { id, personId, conversationId, text }) {
  const pass = createSecret();
  context.sql.exec(
    `INSERT INTO chat_passes
       (id, conversation_id, person_id, pass_hash, status, first_message, created_at)
     VALUES (?, ?, ?, ?, 'waiting', ?, ?)`,
    id,
    conversationId,
    personId,
    hashSecret(pass),
    encryptContent(context, placeText(id, conversationId), text),
    context.now,
  );
  return pass;
}

/**
 * Where a pass stands for this person in this conversation. Anyone else's, or one for another
 * conversation, is unknown.
 * @param {Context} context
 * @param {{ personId: string, conversationId: string, pass: string }} asked
 * @returns {{ id: string, status: "waiting" | "approved" } | null}
 */
export function findPass({ sql, now }, { personId, conversationId, pass }) {
  const [row] = sql
    .exec(
      `SELECT id, status FROM chat_passes
       WHERE pass_hash = ? AND person_id = ? AND conversation_id = ?
         AND (status = 'approved' OR created_at > ?)`,
      hashSecret(pass),
      personId,
      conversationId,
      now - LIMITS.chatRequestMs,
    )
    .toArray();
  return row === undefined ? null : { id: row.id, status: row.status };
}

/**
 * The chats waiting for this person's yes, oldest first.
 * @param {Context} context
 * @param {string} personId
 * @returns {ChatRequest[]}
 */
export function listChatRequests(context, personId) {
  return context.sql
    .exec(
      `SELECT * FROM chat_passes
       WHERE person_id = ? AND status = 'waiting' AND created_at > ? ORDER BY created_at`,
      personId,
      context.now - LIMITS.chatRequestMs,
    )
    .toArray()
    .map((row) => ({
      id: row.id,
      conversationId: row.conversation_id,
      text: readContent(context, placeText(row.id, row.conversation_id), row.first_message),
      askedAt: row.created_at,
    }));
}

/**
 * Turns a pass on. The message it was asked with is no longer needed.
 * @param {Context} context
 * @param {string} passId
 */
export function turnOnPass({ sql }, passId) {
  sql.exec("UPDATE chat_passes SET status = 'approved', first_message = '' WHERE id = ?", passId);
}

/**
 * @param {Context} context
 * @param {string} passId
 */
export function deletePass({ sql }, passId) {
  sql.exec("DELETE FROM chat_passes WHERE id = ?", passId);
}

/**
 * @param {Context} context
 * @param {string} personId
 * @param {string} conversationId
 */
export function countApprovedPasses({ sql }, personId, conversationId) {
  const [{ count }] = sql
    .exec(
      `SELECT COUNT(*) AS count FROM chat_passes
       WHERE person_id = ? AND conversation_id = ? AND status = 'approved'`,
      personId,
      conversationId,
    )
    .toArray();
  return /** @type {number} */ (count);
}

/**
 * Deletes passes, waiting ones too: a person's, a conversation's, or a person's in one conversation.
 * @param {Context} context
 * @param {{ personId?: string, conversationId?: string }} whose
 */
export function deletePasses({ sql }, { personId, conversationId }) {
  if (personId === undefined && conversationId === undefined) {
    throw new Error("Say whose passes to delete.");
  }
  sql.exec(
    `DELETE FROM chat_passes WHERE (?1 IS NULL OR person_id = ?1)
       AND (?2 IS NULL OR conversation_id = ?2)`,
    personId ?? null,
    conversationId ?? null,
  );
}
