import { randomUUID } from "node:crypto";
import { isServerPaused } from "../core/people.js";
import { isLinkAddress } from "./link-addresses.js";
import { recordOnLink } from "./link-log.js";
import { endLinkTurn } from "./link-turns.js";
import { readPublicKey } from "./signed-json.js";

/**
 * Links to other people's systems. A link belongs to one person here, and works once both owners have
 * confirmed the same keys and addresses.
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {import("./link-log.js").LinkVia} LinkVia
 * @typedef {{ termsVersion: number, address: string, sender: string, receiver: string, publicKey: import("./signed-json.js").PublicKey, otherSignInId: string }} Confirmation
 * @typedef {"owner" | "restored"} PauseReason `restored` means that the database was put back, so what
 *   it says about the link may be out of date.
 * @typedef {{ id: string, threadId: string, termsVersion: number, confirmation: number, ownKey: string | null, link: import("./link-messages.js").Link, isPaused: boolean }} OpenLink
 */

/**
 * Makes a link that nothing can use yet. Its key has to be ready, under the same id.
 * @param {Context} context
 * @param {{ id: string, ownerId: string, name: string }} link
 */
export function addLink(context, { id, ownerId, name }) {
  context.sql.exec(
    "INSERT INTO links (id, owner_id, name, thread_id, created_at) VALUES (?, ?, ?, ?, ?)",
    id,
    ownerId,
    name,
    randomUUID(),
    context.now,
  );
  recordOnLink(context, id, "page", "add");
}

/**
 * Puts what both owners confirmed in place of what held before.
 * @param {Context} context
 * @param {string} linkId
 * @param {Confirmation} confirmation
 * @param {import("./signed-json.js").PublicKey} ownKey This server's.
 */
export function confirmLink(context, linkId, confirmation, ownKey) {
  const { termsVersion, address, sender, receiver, publicKey, otherSignInId } = confirmation;
  // Otherwise this server's own messages would count as theirs.
  if (publicKey.x === ownKey.x) throw new Error("The other system has the server's own key.");
  if (!isLinkAddress(address)) throw new Error("The server can't call that address.");
  if (sender === receiver) throw new Error("Both systems have the same name.");
  const [current] = context.sql
    .exec(
      `SELECT ended_at, (SELECT other_sign_in_id FROM link_confirmations
         WHERE link_id = links.id LIMIT 1) AS other FROM links WHERE id = ?`,
      linkId,
    )
    .toArray();
  if (current === undefined || current.ended_at !== null) throw new Error("The link has ended.");
  // Someone else must not get the thread, so another owner needs another link.
  if (current.other !== null && current.other !== otherSignInId) {
    throw new Error("The link belongs to another owner on the other side.");
  }
  endConfirmation(context, linkId);
  context.sql.exec(
    `INSERT INTO link_confirmations (link_id, terms_version, address, sender, receiver, public_key,
       other_sign_in_id, confirmed_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    linkId,
    termsVersion,
    address,
    sender,
    receiver,
    publicKey.x,
    otherSignInId,
    context.now,
  );
  context.sql.exec(
    `INSERT INTO link_own_keys (confirmation, own_key)
     SELECT number, ? FROM link_confirmations WHERE link_id = ? AND ended_at IS NULL`,
    ownKey.x,
    linkId,
  );
  recordOnLink(context, linkId, "page", "confirm");
}

/**
 * The link that a message names, if it can be used at all. One that is unknown, not confirmed, ended,
 * or whose owner has left gives null, and so does one from a database that was put back, because its
 * key may have been replaced since.
 * @param {Context} context
 * @param {string | null} linkId
 * @returns {OpenLink | null}
 */
export function findOpenLink(context, linkId) {
  if (linkId === null) return null;
  const [row] = context.sql
    .exec(
      `SELECT links.id, thread_id, terms_version, number, own_key, sender, receiver, public_key,
         people.is_paused = 1 OR EXISTS (
           SELECT 1 FROM link_pauses WHERE link_id = links.id) AS is_paused
       FROM links JOIN people ON people.id = owner_id
         JOIN link_confirmations ON link_id = links.id AND link_confirmations.ended_at IS NULL
         LEFT JOIN link_own_keys ON confirmation = number
       WHERE links.id = ? AND links.ended_at IS NULL AND people.status = 'active'
         AND NOT EXISTS (
           SELECT 1 FROM link_pauses WHERE link_id = links.id AND reason = 'restored')`,
      linkId,
    )
    .toArray();
  if (row === undefined) return null;
  const publicKey = readPublicKey({ kty: "OKP", crv: "Ed25519", x: row.public_key });
  if (publicKey === null) return null;
  return {
    id: row.id,
    threadId: row.thread_id,
    termsVersion: row.terms_version,
    confirmation: row.number,
    ownKey: row.own_key,
    link: { connectionId: row.id, sender: row.sender, receiver: row.receiver, publicKey },
    isPaused: row.is_paused === 1 || isServerPaused(context),
  };
}

/**
 * @param {Context} context
 * @param {string} linkId
 * @param {PauseReason} reason
 */
export function pauseLink(context, linkId, reason) {
  endLinkTurn(context, linkId);
  context.sql.exec(
    "INSERT OR IGNORE INTO link_pauses (link_id, reason, started_at) VALUES (?, ?, ?)",
    linkId,
    reason,
    context.now,
  );
  recordOnLink(context, linkId, reason === "owner" ? "page" : "server", `pause_${reason}`);
}

/**
 * Ends one kind of pause. Any other goes on.
 * @param {Context} context
 * @param {string} linkId
 * @param {PauseReason} reason
 */
export function resumeLink(context, linkId, reason) {
  context.sql.exec("DELETE FROM link_pauses WHERE link_id = ? AND reason = ?", linkId, reason);
  recordOnLink(context, linkId, "page", `resume_${reason}`);
}

/**
 * Ends a link for good. Its messages stay until their time is up, or until its owner deletes it.
 * @param {Context} context
 * @param {string} linkId
 * @param {LinkVia} via
 */
export function endLink(context, linkId, via) {
  context.sql.exec(
    "UPDATE links SET ended_at = ? WHERE id = ? AND ended_at IS NULL",
    context.now,
    linkId,
  );
  endConfirmation(context, linkId);
  recordOnLink(context, linkId, via, "end");
}

/**
 * Ends every link of someone who leaves.
 * @param {Context} context
 * @param {string} ownerId
 */
export function endLinksOf(context, ownerId) {
  const links = context.sql
    .exec("SELECT id FROM links WHERE owner_id = ? AND ended_at IS NULL", ownerId)
    .toArray();
  for (const { id } of links) endLink(context, id, "server");
}

/**
 * Deletes a link with everything in it. The key that opens its messages goes too: see `link-schema.js`.
 * @param {Context} context
 * @param {string} linkId
 */
export function deleteLink(context, linkId) {
  context.sql.exec("DELETE FROM links WHERE id = ?", linkId);
  recordOnLink(context, linkId, "page", "delete");
}

/**
 * @param {Context} context
 * @param {string} linkId
 */
function endConfirmation(context, linkId) {
  const { sql, now } = context;
  endLinkTurn(context, linkId);
  sql.exec(
    "UPDATE link_confirmations SET ended_at = ? WHERE link_id = ? AND ended_at IS NULL",
    now,
    linkId,
  );
}
