import { decryptText, encryptText, isEncrypted } from "./encryption.js";
import { RuleError } from "./rule-error.js";

/**
 * Reads what people and their Claudes wrote, whether it is stored readable or encrypted with its
 * conversation's own key, which is kept outside this database (see `conversation-keys.js`).
 * Nothing writes encrypted text yet: that starts once every version a deploy could go back to
 * can read it.
 * @typedef {import("./log.js").Context} Context
 * @typedef {typeof CONTENT_COLUMNS[number]["column"]} ContentColumn
 * @typedef {{ conversationId: string, column: ContentColumn, ownerId: string }} Place Where a text
 *   belongs. A text moved anywhere else doesn't open.
 */

/** Every column that holds someone's words, and whose they are. */
export const CONTENT_COLUMNS = /** @type {const} */ ([
  { table: "conversations", column: "topic", conversation: "id", owner: "created_by" },
  { table: "messages", column: "text", conversation: "conversation_id", owner: "sender_id" },
  { table: "briefs", column: "goal", conversation: "conversation_id", owner: "id" },
  { table: "briefs", column: "may_share", conversation: "conversation_id", owner: "id" },
  { table: "briefs", column: "may_agree", conversation: "conversation_id", owner: "id" },
  { table: "participants", column: "note", conversation: "conversation_id", owner: "person_id" },
  {
    table: "participants",
    column: "next_step",
    conversation: "conversation_id",
    owner: "person_id",
  },
  { table: "agreed_actions", column: "title", conversation: "conversation_id", owner: "id" },
  { table: "agreed_actions", column: "place", conversation: "conversation_id", owner: "id" },
]);

/** What stands in for a text whose key is missing. */
export const UNREADABLE_TEXT =
  "(This can't be read. If that is still so in a few minutes, its key is lost.)";

/** @param {Place} place */
const listPlace = ({ conversationId, column, ownerId }) => [conversationId, column, ownerId];

/** @returns {RuleError} */
const refuseUnreadable = () =>
  new RuleError(
    "unreadable",
    "The server can't find the key to this conversation.",
    "Try again in a few minutes. If it still can't be read, delete it on the server's website and start a new one.",
  );

/**
 * Throws unless the conversation's words can be read, so nobody approves or acts on what they can't see.
 * @param {Context} context
 * @param {string} conversationId
 */
function requireReadable({ findKey }, conversationId) {
  const key = findKey(conversationId);
  if (key === null) throw refuseUnreadable();
  return key;
}

/**
 * The text as it is stored. An empty one stays empty.
 * @param {Context} context
 * @param {Place} place
 * @param {string} text
 */
export function encryptContent(context, place, text) {
  if (text === "") return "";
  return encryptText(text, requireReadable(context, place.conversationId), listPlace(place));
}

/**
 * The text that was stored, or `UNREADABLE_TEXT`. One without the mark was written by a version of
 * the server from before encryption.
 * @param {Context} context
 * @param {Place} place
 * @param {string} stored
 */
export function readContent({ findKey }, place, stored) {
  if (!isEncrypted(stored)) return stored;
  const key = findKey(place.conversationId);
  const text = key === null ? null : decryptText(stored, key, listPlace(place));
  return text ?? UNREADABLE_TEXT;
}
