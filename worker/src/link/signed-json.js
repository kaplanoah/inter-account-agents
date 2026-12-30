import { Buffer } from "node:buffer";
import { FlattenedSign, calculateJwkThumbprint, flattenedVerify, importJWK } from "jose";
import { writeCanonicalJson } from "./canonical-json.js";

/**
 * Signs JSON the way A2A signs its agent cards: a JSON Web Signature (RFC 7515) over canonical
 * JSON, which travels beside the JSON instead of around it. The keys are Ed25519 (RFC 8037).
 *
 * `kind` says what was signed and is part of what the signature covers, so a signature for one kind
 * of document never passes for another (RFC 8725, section 3.11).
 * @typedef {{ protected: string, signature: string }} Signature
 * @typedef {{ kty: "OKP", crv: "Ed25519", x: string }} PublicKey
 * @typedef {{ key: import("jose").CryptoKey, publicKey: PublicKey, keyId: string }} SigningKey
 */

const ALGORITHM = "EdDSA";
const HEADER_NAMES = "alg,kid,typ";

// 32 bytes in base64url.
const KEY_PART = /^[A-Za-z0-9_-]{43}$/;

// The points of small order, by their first 255 bits. With one of these as the key, a signature
// that anyone can make up fits every document.
const WEAK_KEYS = new Set([
  "00".repeat(32),
  `01${"00".repeat(31)}`,
  "26e8958fc2b227b045c3f489f2ef98f0d5dfac05d3c63339b13802886d53fc05",
  "c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a",
  `ec${"ff".repeat(30)}7f`,
]);

/** @param {unknown} document */
const encodeDocument = (document) => new TextEncoder().encode(writeCanonicalJson(document));

/**
 * The public half of a key, with everything else left out, or null if it isn't an Ed25519 key.
 * @param {unknown} value
 * @returns {PublicKey | null}
 */
export function readPublicKey(value) {
  if (typeof value !== "object" || value === null) return null;
  const { kty, crv, x } = /** @type {Record<string, unknown>} */ (value);
  if (kty !== "OKP" || crv !== "Ed25519") return null;
  if (typeof x !== "string" || !KEY_PART.test(x)) return null;
  const bytes = Buffer.from(x, "base64url");
  // Another spelling of the same key would have another fingerprint, and people compare those.
  if (bytes.toString("base64url") !== x) return null;
  bytes[31] &= 0x7f;
  return isTooLarge(bytes) || WEAK_KEYS.has(bytes.toString("hex")) ? null : { kty, crv, x };
}

/**
 * Whether the number in a key isn't below the curve's prime, 2^255 - 19. Such a number is a second
 * spelling of a smaller one.
 * @param {Buffer} bytes The number, lowest byte first, without the sign in its last bit.
 */
const isTooLarge = (bytes) =>
  bytes[0] >= 0xed && bytes[31] === 0x7f && bytes.subarray(1, 31).every((byte) => byte === 0xff);

/**
 * A short name for a key that nobody can make another key fit: its SHA-256 thumbprint (RFC 7638).
 * People compare it, so it's also what they see.
 * @param {PublicKey} publicKey
 */
export const makeKeyId = (publicKey) => calculateJwkThumbprint(publicKey, "sha256");

/**
 * Opens the signing key kept in a secret. Its errors never repeat what the secret holds.
 * @param {string} secret A private key as JSON (a JSON Web Key).
 * @returns {Promise<SigningKey>}
 */
export async function openSigningKey(secret) {
  const problem = new Error("The signing key isn't an Ed25519 private key.");
  let stored;
  try {
    stored = JSON.parse(secret);
  } catch {
    throw problem;
  }
  const publicKey = readPublicKey(stored);
  if (publicKey === null || !KEY_PART.test(stored.d)) throw problem;
  let key;
  try {
    key = await importJWK({ ...publicKey, d: stored.d }, ALGORITHM);
  } catch {
    throw problem;
  }
  if (key instanceof Uint8Array) throw problem;
  const signingKey = { key, publicKey, keyId: await makeKeyId(publicKey) };
  // Cloudflare's runtime also takes two halves of different keys, which would sign what nobody can
  // check.
  const trial = { kind: "trial" };
  const signature = await signJson(trial, { ...trial, signingKey });
  if (!(await isSignedJson(trial, signature, { ...trial, publicKey }))) throw problem;
  return signingKey;
}

/**
 * @param {unknown} document
 * @param {{ kind: string, signingKey: SigningKey }} options
 * @returns {Promise<Signature>}
 */
export async function signJson(document, { kind, signingKey }) {
  const { protected: header, signature } = await new FlattenedSign(encodeDocument(document))
    .setProtectedHeader({ alg: ALGORITHM, kid: signingKey.keyId, typ: kind })
    .sign(signingKey.key);
  if (header === undefined) throw new Error("The signature has no header.");
  return { protected: header, signature };
}

/**
 * Whether the holder of this one known key signed exactly this document, as this kind. The key
 * always comes from what was agreed before, never from the signature.
 * @param {unknown} document
 * @param {Signature} signature
 * @param {{ kind: string, publicKey: PublicKey }} expected
 */
export async function isSignedJson(document, signature, { kind, publicKey }) {
  try {
    const { protectedHeader } = await flattenedVerify(
      {
        payload: Buffer.from(encodeDocument(document)).toString("base64url"),
        protected: signature.protected,
        signature: signature.signature,
      },
      await importJWK(publicKey, ALGORITHM),
      { algorithms: [ALGORITHM] },
    );
    return (
      Object.keys(protectedHeader ?? {})
        .sort()
        .join(",") === HEADER_NAMES &&
      protectedHeader?.typ === kind &&
      protectedHeader.kid === (await makeKeyId(publicKey))
    );
  } catch {
    return false;
  }
}
