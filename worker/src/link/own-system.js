import { Buffer } from "node:buffer";
import { deriveKey } from "../server-keys.js";
import { nameSystem } from "./link-card.js";
import { openSigningKey } from "./signed-json.js";

/** Where linked systems send their messages. */
export const LINK_PATH = "/a2a";

/** What comes before the 32 bytes of an Ed25519 private key in PKCS #8 (RFC 8410, section 7). */
const PRIVATE_KEY_START = Buffer.from([
  0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20,
]);

/**
 * The key that the server signs its messages with. It is derived like every other key, so no host has
 * to make one. The number in its use lets it be replaced alone, and both owners then confirm the new
 * one. Nothing but the signing key leaves this function.
 * @param {string} serverSecret
 */
export async function openOwnKey(serverSecret) {
  const seed = new Uint8Array(await deriveKey(serverSecret, "link-signing-key 1"));
  const key = await crypto.subtle.importKey(
    "pkcs8",
    Buffer.concat([PRIVATE_KEY_START, seed]),
    "Ed25519",
    true,
    ["sign"],
  );
  return openSigningKey(JSON.stringify(await crypto.subtle.exportKey("jwk", key)));
}

/**
 * What the server is to other systems.
 * @param {string} origin
 * @param {{ HOST_NAME: string, SERVER_SECRET: string }} env
 * @returns {Promise<import("./link-card.js").SystemFacts>}
 */
export async function readOwnSystem(origin, { HOST_NAME, SERVER_SECRET }) {
  const { publicKey } = await openOwnKey(SERVER_SECRET);
  return { name: nameSystem(HOST_NAME), address: origin + LINK_PATH, publicKey };
}
