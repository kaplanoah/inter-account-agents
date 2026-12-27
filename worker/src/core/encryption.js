import { Buffer } from "node:buffer";
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

// Marks a stored text as encrypted, and how. It starts with a control character, which
// `checkPlainText` refuses, so nobody can write a text that passes for one.
export const ENCRYPTED_MARK = "\u0001v1.";

const CIPHER = "aes-256-gcm";
const IV_BYTES = 12;
const TAG_BYTES = 16;

/** @param {string[]} place */
const encodePlace = (place) => Buffer.from(JSON.stringify(place));

/**
 * Encrypts text for a database column (AES-256-GCM). It is synchronous, unlike Web Crypto, so it
 * can run inside a transaction.
 * @param {string} text
 * @param {Buffer} key 32 random bytes.
 * @param {string[]} place Where the text belongs, such as its column and row. It opens nowhere else.
 */
export function encryptText(text, key, place) {
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(CIPHER, key, iv);
  cipher.setAAD(encodePlace(place));
  const encrypted = Buffer.concat([iv, cipher.update(text, "utf8"), cipher.final()]);
  return ENCRYPTED_MARK + Buffer.concat([encrypted, cipher.getAuthTag()]).toString("base64url");
}

/** @param {string} stored */
export const isEncrypted = (stored) => stored.startsWith(ENCRYPTED_MARK);

/**
 * The text that was encrypted, or null if it was changed, moved, or encrypted with another key.
 * @param {string} stored
 * @param {Buffer} key
 * @param {string[]} place
 */
export function decryptText(stored, key, place) {
  const bytes = Buffer.from(stored.slice(ENCRYPTED_MARK.length), "base64url");
  if (bytes.length < IV_BYTES + TAG_BYTES) return null;
  const decipher = createDecipheriv(CIPHER, key, bytes.subarray(0, IV_BYTES), {
    authTagLength: TAG_BYTES,
  });
  decipher.setAAD(encodePlace(place));
  decipher.setAuthTag(bytes.subarray(-TAG_BYTES));
  try {
    const text = decipher.update(bytes.subarray(IV_BYTES, -TAG_BYTES));
    return Buffer.concat([text, decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}
