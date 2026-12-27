import { randomUUID } from "node:crypto";
import { listConversationsWithoutKey, encryptReadableContent } from "./core/old-content.js";
import { forgetUnusedKey, listUnusedKeys, noteNewKey } from "./core/unused-keys.js";

/**
 * Keeps the keys in step with the conversations in the database.
 * @typedef {import("./core/log.js").Context} Context
 * @typedef {import("./conversation-keys.js").ConversationKeys} ConversationKeys
 */

/**
 * @param {Context} context
 * @param {ConversationKeys} keys
 */
export async function loadKeys({ sql, now }, keys) {
  const rows = sql.exec("SELECT id FROM conversations").toArray();
  await keys.load(
    rows.map(({ id }) => id),
    now,
  );
}

/**
 * Makes the key for a conversation about to start, and gives the conversation's id.
 * @param {Context} context
 * @param {ConversationKeys} keys
 */
export async function prepareConversation(context, keys) {
  const conversationId = randomUUID();
  noteNewKey(context, conversationId);
  await keys.create(conversationId);
  return conversationId;
}

/**
 * Encrypts what a version from before encryption left readable. Call it once the keys are loaded.
 * @param {Context} context
 * @param {ConversationKeys} keys
 */
export async function encryptOldContent(context, keys) {
  encryptReadableContent(context);
  for (const conversationId of listConversationsWithoutKey(context)) {
    await keys.create(conversationId);
    // At once, so a failure at the next key leaves none that is in use but looks unused.
    encryptReadableContent(context);
  }
}

/**
 * Deletes the keys of conversations that are gone. One that can't be deleted now is tried again.
 * @param {Context} context
 * @param {ConversationKeys} keys
 */
export async function deleteUnusedKeys(context, keys) {
  for (const conversationId of listUnusedKeys(context)) {
    noteNewKey(context, conversationId);
    await keys.delete(conversationId);
    forgetUnusedKey(context, conversationId);
  }
}
