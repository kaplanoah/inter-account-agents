import { randomUUID } from "node:crypto";
import { decryptText, encryptText } from "../core/encryption.js";
import { LIMITS } from "../core/limits.js";
import { recordInLog } from "../core/log.js";
import { checkPlainText } from "../core/plain-text.js";
import { LINK_LIMITS } from "./link-limits.js";
import { markChange } from "./link-restores.js";
import { endLinkTurnsOf } from "./link-turns.js";

/**
 * A person's own Instructions: how their Claudes should talk with others for them. Only they see them,
 * and they change only on the website, because they'd steer every Claude that gets them.
 *
 * Every version has a key of its own, kept outside the database, that goes with it. So an old version
 * never comes back to life with a database that was put back: it just can't be read. One put back to
 * before the first version would seem to have none, so every change is marked too, and stops the links.
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {import("../core/log.js").Actor} Actor
 * @typedef {import("../conversation-keys.js").ConversationKeys} Keys
 * @typedef {{ text: string, isReadable: true, changedAt: number | null } | { text: null, isReadable: false, changedAt: number }} Instructions
 *   Empty when there are none. Ones that can't be read never count as none: a Claude has to stop then.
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
  const changedAt = row.changed_at;
  return text === null
    ? { text, isReadable: false, changedAt }
    : { text, isReadable: true, changedAt };
}

/**
 * Puts new words in place of the old ones.
 * @param {() => Context & { transact: (run: () => void) => void }} openContext
 * @param {Keys} keys
 * @param {Actor} actor
 * @param {string} words
 */
export async function saveInstructions(openContext, keys, actor, words) {
  const text = checkPlainText(words, {
    name: "text",
    maxLength: LINK_LIMITS.instructionsLength,
  });
  const { personId } = actor;
  const starting = openContext();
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
    // A chat that got the old version must not go on with it.
    endLinkTurnsOf(saving, personId);
    markChange(saving);
  });
}

/**
 * Clearing is asked for on its own, never by saving an empty box, since the box is also empty while the
 * Instructions can't be read.
 * @param {Context & { transact: (run: () => void) => void }} context
 * @param {Actor} actor
 */
export function clearInstructions(context, actor) {
  context.transact(() => {
    context.sql.exec("DELETE FROM instructions WHERE person_id = ?", actor.personId);
    recordInLog(context, actor, "remove_instructions");
    endLinkTurnsOf(context, actor.personId);
    markChange(context);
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
