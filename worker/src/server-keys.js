import { Buffer } from "node:buffer";

/**
 * What each derived key is for. A value sealed for one use can't be opened for another.
 * @typedef {"wake-key" | "sign-in" | "approval-form"} KeyUse
 */

/**
 * @param {string} text
 */
const encode = (text) => new TextEncoder().encode(text);

/**
 * Derives a key for one use from the server's secret (HKDF, RFC 5869).
 * @param {string} serverSecret
 * @param {KeyUse} use
 */
async function deriveKey(serverSecret, use) {
  if (serverSecret.length < 32) throw new Error("SERVER_SECRET must have at least 32 characters.");
  const secret = await crypto.subtle.importKey("raw", encode(serverSecret), "HKDF", false, [
    "deriveBits",
  ]);
  return crypto.subtle.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(32),
      info: encode(`inter-account-agents ${use}`),
    },
    secret,
    256,
  );
}

/**
 * @param {string} serverSecret
 * @param {KeyUse} use
 */
async function deriveSealingKey(serverSecret, use) {
  const key = await deriveKey(serverSecret, use);
  return crypto.subtle.importKey("raw", key, "AES-GCM", false, ["encrypt", "decrypt"]);
}

/**
 * @param {string} serverSecret
 * @param {KeyUse} use
 */
export async function deriveSigningKey(serverSecret, use) {
  return new Uint8Array(await deriveKey(serverSecret, use));
}

/**
 * Encrypts text (AES-256-GCM) so only this server can read it, and only for the same owner.
 * @param {string} text
 * @param {{ serverSecret: string, use: KeyUse, owner: string }} seal
 */
export async function sealText(text, { serverSecret, use, owner }) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const sealed = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: encode(owner) },
    await deriveSealingKey(serverSecret, use),
    encode(text),
  );
  return Buffer.concat([iv, new Uint8Array(sealed)]).toString("base64url");
}

/**
 * The text that was sealed, or null if it was changed, belongs to someone else, or was sealed with
 * another secret.
 * @param {string} sealed
 * @param {{ serverSecret: string, use: KeyUse, owner: string }} seal
 */
export async function openText(sealed, { serverSecret, use, owner }) {
  const bytes = new Uint8Array(Buffer.from(sealed, "base64url"));
  const key = await deriveSealingKey(serverSecret, use);
  try {
    const text = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes.subarray(0, 12), additionalData: encode(owner) },
      key,
      bytes.subarray(12),
    );
    return new TextDecoder().decode(text);
  } catch {
    return null;
  }
}
