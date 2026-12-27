import { createHash, randomBytes } from "node:crypto";

/** A random value nobody can guess, for a turn code or a sign-in. */
export function createSecret() {
  return randomBytes(32).toString("base64url");
}

/**
 * Secrets are kept only as this. They are random, so a plain hash is enough.
 * @param {string} secret
 */
export function hashSecret(secret) {
  return createHash("sha256").update(secret).digest("hex");
}
