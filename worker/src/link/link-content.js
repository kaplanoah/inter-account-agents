import { decryptText, encryptText } from "../core/encryption.js";

/**
 * The words on a link are stored encrypted, with a key of the link's own that is kept outside the
 * database.
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {{ linkId: string, direction: "in" | "out", messageId: string }} LinkPlace Where a message
 *   belongs. Moved anywhere else, it doesn't open.
 */

/** @param {LinkPlace} place */
const listPlace = ({ linkId, direction, messageId }) => [
  "link_messages",
  "body",
  linkId,
  direction,
  messageId,
];

/**
 * @param {Buffer} key
 * @param {LinkPlace} place
 * @param {string} body
 */
export const encryptLinkMessage = (key, place, body) => encryptText(body, key, listPlace(place));

/**
 * The message as it was stored, or null if its key is missing or it was changed.
 * @param {Context} context
 * @param {LinkPlace} place
 * @param {string} stored
 */
export function readLinkMessage({ findKey }, place, stored) {
  const key = findKey(place.linkId);
  return key === null ? null : decryptText(stored, key, listPlace(place));
}
