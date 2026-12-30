import { randomUUID } from "node:crypto";
import { UNREADABLE_TEXT } from "../core/content.js";
import { decryptText, encryptText } from "../core/encryption.js";
import { LIMITS } from "../core/limits.js";
import { recordInLog } from "../core/log.js";
import { checkPlainText } from "../core/plain-text.js";
import { LINK_LIMITS } from "./link-limits.js";

/**
 * A person's own Instructions: how their Claudes should talk with others for them. Only they see them,
 * and they change only on the website, because they'd steer every Claude that gets them.
 *
 * Every version has a key of its own, kept outside the database, that goes with it. So an old version
 * never comes back to life with a database that was put back: it just can't be read.
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {import("../core/log.js").Actor} Actor
 * @typedef {import("../conversation-keys.js").ConversationKeys} Keys
 * @typedef {{ text: string, isReadable: boolean, changedAt: number | null }} Instructions Empty when
 *   there are none.
 */

/** @param {string} personId @param {string} keyId */
const listPlace = (personId, keyId) => ["instructions", "body", personId, keyId];

/**
 * @param {Context} context
 * @param {string} personId
 */
const findRow = ({ sql }, personId) =>
  sql.exec("SELECT * FROM instructions WHERE person_id = ?", personId).toArray()[0] ?? null;

/**
 * @param {Context} context
 * @param {Keys} keys
 * @param {string} personId
 * @returns {Promise<Instructions>}
 */
export async function readInstructions(context, keys, personId) {
  const row = findRow(context, personId);
  if (row === null) return { text: "", isReadable: true, changedAt: null };
  await keys.load([row.key_id], context.now);
  const key = keys.find(row.key_id);
  const text = key === null ? null : decryptText(row.body, key, listPlace(personId, row.key_id));
  return { text: text ?? UNREADABLE_TEXT, isReadable: text !== null, changedAt: row.changed_at };
}

/**
 * Puts new words in place of the old ones. With none, the Instructions are gone.
 * @param {() => Context & { transact: (run: () => void) => void }} openContext
 * @param {Keys} keys
 * @param {Actor} actor
 * @param {string} words
 */
export async function saveInstructions(openContext, keys, actor, words) {
  const text = checkPlainText(words, {
    name: "text",
    maxLength: LINK_LIMITS.instructionsLength,
    isOptional: true,
  });
  const { personId } = actor;
  const starting = openContext();
  if (text === "") {
    starting.transact(() => {
      starting.sql.exec("DELETE FROM instructions WHERE person_id = ?", personId);
      recordInLog(starting, actor, "remove_instructions");
    });
    return;
  }
  const keyId = randomUUID();
  // Written down first, so that a failure halfway leaves no key behind.
  starting.sql.exec(
    "INSERT INTO instruction_unused_keys (key_id, delete_at) VALUES (?, ?)",
    keyId,
    starting.now + LIMITS.keyRetryMs,
  );
  await keys.create(keyId);
  const key = /** @type {Buffer} */ (keys.find(keyId));
  const saving = openContext();
  saving.transact(() => {
    saving.sql.exec(
      `INSERT INTO instructions (person_id, key_id, body, changed_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (person_id) DO UPDATE
         SET key_id = excluded.key_id, body = excluded.body, changed_at = excluded.changed_at`,
      personId,
      keyId,
      encryptText(text, key, listPlace(personId, keyId)),
      saving.now,
    );
    saving.sql.exec("DELETE FROM instruction_unused_keys WHERE key_id = ?", keyId);
    recordInLog(saving, actor, "change_instructions");
  });
}

/**
 * Deletes the keys of old versions. One that can't be deleted now is tried again.
 * @param {Context} context
 * @param {Keys} keys
 */
export async function deleteOldInstructionKeys({ sql, now }, keys) {
  const unused = sql
    .exec(
      `SELECT key_id FROM instruction_unused_keys WHERE delete_at <= ? AND key_id NOT IN (
         SELECT key_id FROM instructions)`,
      now,
    )
    .toArray();
  for (const { key_id: keyId } of unused) {
    const retryAt = now + LIMITS.keyRetryMs;
    sql.exec("UPDATE instruction_unused_keys SET delete_at = ? WHERE key_id = ?", retryAt, keyId);
    await keys.delete(keyId);
    sql.exec("DELETE FROM instruction_unused_keys WHERE key_id = ?", keyId);
  }
}
