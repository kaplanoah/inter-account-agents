import { createHash, randomUUID } from "node:crypto";
import { DAY_MS } from "../core/limits.js";
import { isServerPaused, requireHost } from "../core/people.js";
import { checkPlainText } from "../core/plain-text.js";
import { RuleError } from "../core/rule-error.js";
import { createSecret, hashSecret } from "../core/secrets.js";
import { writeCanonicalJson } from "./canonical-json.js";
import { LINK_LIMITS } from "./link-limits.js";
import { recordOnLink } from "./link-log.js";
import { TERMS, TERMS_VERSION } from "./link-terms.js";
import { addLink, confirmLink } from "./links.js";
import { readPublicKey } from "./signed-json.js";

/**
 * How two systems get linked: the host offers it, the other owner confirms what they see, and the host
 * confirms the same last. Until then the link can't be used. A new key or address for a link goes
 * through all of it again.
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {import("../core/log.js").Actor} Actor
 * @typedef {import("./link-card.js").SystemFacts} SystemFacts
 * @typedef {{ signInId: string, username: string }} Account
 * @typedef {"mismatch" | "replaced" | "confirmed" | "cancelled"} EndReason
 * @typedef {{ id: string, linkId: string, threadId: string, linkName: string, termsVersion: number, own: SystemFacts, other: SystemFacts, otherAccount: Account, expiresAt: number, isConfirmedByOther: boolean, endReason: EndReason | null, shownHash: string }} Offer
 *   `shownHash` covers everything that an owner sees and confirms.
 */

const COLUMNS = `link_offers.*, links.thread_id, links.name AS link_name`;
const FROM = "link_offers JOIN links ON links.id = link_id";

/**
 * @param {import("../core/schema.js").Row} row
 * @returns {Offer}
 */
function readRow(row) {
  const own = readFacts(row.own_name, row.own_address, row.own_key);
  const other = readFacts(row.name, row.address, row.public_key);
  const shown = {
    kind: "agent-link.offer.v1",
    connection_id: row.link_id,
    context_id: row.thread_id,
    own,
    other,
    other_sign_in_id: row.other_sign_in_id,
    terms_version: row.terms_version,
    terms: TERMS,
  };
  return {
    id: row.id,
    linkId: row.link_id,
    threadId: row.thread_id,
    linkName: row.link_name,
    termsVersion: row.terms_version,
    own,
    other,
    otherAccount: { signInId: row.other_sign_in_id, username: row.other_username },
    expiresAt: row.expires_at,
    isConfirmedByOther: row.other_confirmed_at !== null,
    endReason: row.end_reason,
    shownHash: createHash("sha256").update(writeCanonicalJson(shown)).digest("base64url"),
  };
}

/**
 * @param {string} name
 * @param {string} address
 * @param {string} x
 * @returns {SystemFacts}
 */
function readFacts(name, address, x) {
  const publicKey = readPublicKey({ kty: "OKP", crv: "Ed25519", x });
  if (publicKey === null) throw new Error("An offer holds a key that isn't one.");
  return { name, address, publicKey };
}

/** One answer for a link that never was, was used, or is too old, so it tells nobody which. */
const refuseGoneOffer = () =>
  new RuleError(
    "offer_gone",
    "This link can't be used any more.",
    "Ask the person who sent it for a new one.",
  );

/** @param {Context} context */
function requireServerOn(context) {
  if (!isServerPaused(context)) return;
  throw new RuleError(
    "server_paused",
    "The server is switched off, so nothing can be linked.",
    "Try again once the person who runs it has turned it back on.",
  );
}

/**
 * Offers a link to the owner of another system. Without `linkId` it's a new link, whose key has to be
 * ready under `newLinkId`.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ newLinkId: string, linkId?: string, linkName: string, own: SystemFacts, other: SystemFacts, otherAccount: Account }} input
 * @returns {{ token: string, offer: Offer }} The token is only in the address that the host sends.
 */
export function makeOffer(context, actor, input) {
  const { sql, now } = context;
  const { newLinkId, own, other, otherAccount } = input;
  requireHost(context, actor);
  requireServerOn(context);
  requireRoomForOffer(context, input.linkId === undefined);
  requireDifferentSystems(context, input.linkId ?? newLinkId, own, other);
  if (input.linkId === undefined) {
    const name = checkPlainText(input.linkName, { name: "name", maxLength: 40, isOneLine: true });
    requireFreeName(context, name);
    addLink(context, { id: newLinkId, ownerId: actor.personId, name });
  } else {
    requireSameOwner(context, actor, { linkId: input.linkId, otherAccount });
    endOffers(context, input.linkId, "replaced");
  }
  const linkId = input.linkId ?? newLinkId;
  const token = createSecret();
  const id = randomUUID();
  sql.exec(
    `INSERT INTO link_offers (id, link_id, token_hash, terms_version, name, address, public_key,
       own_name, own_address, own_key, other_sign_in_id, other_username, made_at, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    linkId,
    hashSecret(token),
    TERMS_VERSION,
    other.name,
    other.address,
    other.publicKey.x,
    own.name,
    own.address,
    own.publicKey.x,
    otherAccount.signInId,
    otherAccount.username,
    now,
    now + LINK_LIMITS.offerLifeMs,
  );
  recordOnLink(context, linkId, "page", "offer");
  return { token, offer: requireOffer(context, id) };
}

/**
 * @param {Context} context
 * @param {boolean} isNew
 */
function requireRoomForOffer({ sql, now }, isNew) {
  const [{ offers }] = sql
    .exec("SELECT COUNT(*) AS offers FROM link_log WHERE action = 'offer' AND at > ?", now - DAY_MS)
    .toArray();
  if (offers >= LINK_LIMITS.offersPerDay) {
    throw new RuleError(
      "too_many_offers",
      `You've made ${LINK_LIMITS.offersPerDay} links to send in the last day, which is the limit.`,
      "Try again tomorrow.",
    );
  }
  const [{ links }] = sql
    .exec("SELECT COUNT(*) AS links FROM links WHERE ended_at IS NULL")
    .toArray();
  if (isNew && links >= LINK_LIMITS.maxLinks) {
    throw new RuleError(
      "too_many_systems",
      `The server has ${LINK_LIMITS.maxLinks} linked systems, which is the limit.`,
      "End one that's no longer used, then try again.",
    );
  }
}

/**
 * @param {Context} context
 * @param {string} linkId
 * @param {SystemFacts} own
 * @param {SystemFacts} other
 */
function requireDifferentSystems({ sql }, linkId, own, other) {
  const isOwn =
    own.publicKey.x === other.publicKey.x ||
    own.name.toLowerCase() === other.name.toLowerCase() ||
    new URL(own.address).host === new URL(other.address).host;
  if (isOwn) {
    throw new RuleError(
      "own_system",
      "That system has the same key, name, or address as the server itself.",
      "Ask its owner to give it its own.",
    );
  }
  const taken = sql
    .exec(
      `SELECT 1 FROM link_confirmations WHERE public_key = ? AND ended_at IS NULL AND link_id <> ?`,
      other.publicKey.x,
      linkId,
    )
    .toArray();
  if (taken.length === 0) return;
  throw new RuleError(
    "key_taken",
    "Another linked system already has that key.",
    "End that link first, or ask its owner to give each system its own key.",
  );
}

/**
 * @param {Context} context
 * @param {string} name
 */
function requireFreeName({ sql }, name) {
  if (
    sql.exec("SELECT 1 FROM links WHERE name = ? AND ended_at IS NULL", name).toArray().length === 0
  ) {
    return;
  }
  throw new RuleError(
    "link_name_taken",
    `Another linked system is already called ${name}.`,
    "Give this one another name.",
  );
}

/**
 * Someone else must never get a link's messages, so another owner needs another link.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ linkId: string, otherAccount: Account }} link
 */
function requireSameOwner({ sql }, actor, { linkId, otherAccount }) {
  const [link] = sql
    .exec(
      `SELECT ended_at, EXISTS (
         SELECT 1 FROM link_offers WHERE link_id = links.id AND other_sign_in_id <> ?1
         UNION ALL
         SELECT 1 FROM link_confirmations WHERE link_id = links.id AND other_sign_in_id <> ?1
       ) AS has_other_owner FROM links WHERE id = ?2 AND owner_id = ?3`,
      otherAccount.signInId,
      linkId,
      actor.personId,
    )
    .toArray();
  if (link === undefined || link.ended_at !== null) throw refuseUnknownOffer();
  if (link.has_other_owner === 0) return;
  throw new RuleError(
    "other_owner",
    "That link was offered to another GitHub account.",
    "Make a new link for this one.",
  );
}

const refuseUnknownOffer = () =>
  new RuleError(
    "system_not_found",
    "There is no linked system like that.",
    "Look at your linked systems again. It may have been removed.",
  );

/**
 * @param {Context} context
 * @param {string} id
 */
function requireOffer({ sql }, id) {
  const [row] = sql
    .exec(`SELECT ${COLUMNS} FROM ${FROM} WHERE link_offers.id = ? AND links.ended_at IS NULL`, id)
    .toArray();
  if (row === undefined) throw refuseUnknownOffer();
  return readRow(row);
}

/**
 * The offer behind the address that the host sent, or null if it's gone. One that both owners have
 * confirmed stays a while, so that the other owner can still copy what their system needs. Finding it
 * changes nothing, since a chat app may open the address to show a preview.
 * @param {Context} context
 * @param {string} token
 * @returns {Offer | null}
 */
export function findOffer({ sql, now }, token) {
  const [row] = sql
    .exec(
      `SELECT ${COLUMNS} FROM ${FROM} WHERE token_hash = ?
         AND (link_offers.ended_at IS NULL OR end_reason = 'confirmed')
         AND expires_at > ? AND links.ended_at IS NULL`,
      hashSecret(token),
      now,
    )
    .toArray();
  return row === undefined ? null : readRow(row);
}

/**
 * The offer, for the one GitHub account it was made for.
 * @param {Context} context
 * @param {string} token
 * @param {string} signInId
 */
export function openOffer(context, token, signInId) {
  const offer = findOffer(context, token);
  if (offer === null) throw refuseGoneOffer();
  if (offer.otherAccount.signInId !== signInId) {
    throw new RuleError(
      "other_account",
      "This link is for another GitHub account.",
      "Sign in with the account you gave the person who sent it.",
    );
  }
  return offer;
}

/**
 * What the host's page shows about a link: the offer that is open, that ran out a moment ago, or that
 * the other owner refused.
 * @param {Context} context
 * @param {string} linkId
 * @returns {Offer | null}
 */
export function findShownOffer({ sql }, linkId) {
  const [row] = sql
    .exec(
      `SELECT ${COLUMNS} FROM ${FROM} WHERE link_id = ? ORDER BY link_offers.rowid DESC LIMIT 1`,
      linkId,
    )
    .toArray();
  if (row === undefined) return null;
  const offer = readRow(row);
  return offer.endReason === null || offer.endReason === "mismatch" ? offer : null;
}

/**
 * The offer, while it can still be confirmed or refused.
 * @param {Context} context
 * @param {string} token
 * @param {string} signInId
 */
function requireOpenOffer(context, token, signInId) {
  const offer = openOffer(context, token, signInId);
  if (offer.endReason !== null) throw refuseGoneOffer();
  return offer;
}

/**
 * @param {Offer} offer
 * @param {string} shownHash
 */
function requireShown(offer, shownHash) {
  if (offer.shownHash === shownHash) return;
  throw new RuleError(
    "offer_changed",
    "This isn't what the page showed you. Nothing was confirmed.",
    "Open the page again, and compare the keys once more.",
  );
}

/**
 * The other owner says that both systems are the right ones. The link still can't be used.
 * @param {Context} context
 * @param {{ token: string, signInId: string, shownHash: string }} input
 */
export function confirmOffer(context, { token, signInId, shownHash }) {
  requireServerOn(context);
  const offer = requireOpenOffer(context, token, signInId);
  requireShown(offer, shownHash);
  if (offer.isConfirmedByOther) return;
  context.sql.exec(
    "UPDATE link_offers SET other_confirmed_at = ? WHERE id = ?",
    context.now,
    offer.id,
  );
  recordOnLink(context, offer.linkId, "other_owner", "confirm_offer");
}

/**
 * The other owner says that something doesn't match. It has to be marked: see `link-restores.js`. It only stops
 * something, so it works while the server is switched off too.
 * @param {Context} context
 * @param {{ token: string, signInId: string, shownHash: string }} input
 */
export function rejectOffer(context, { token, signInId, shownHash }) {
  const offer = requireOpenOffer(context, token, signInId);
  // Another offer may have been opened in another tab since.
  requireShown(offer, shownHash);
  endOffers(context, offer.linkId, "mismatch");
  recordOnLink(context, offer.linkId, "other_owner", "reject_offer");
}

/**
 * The host confirms last, and the link works from then on, unless it's paused. It has to be marked
 * before: see `widenLinks`.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ offerId: string, shownHash: string, ownKey: import("./signed-json.js").PublicKey }} input
 *   The key that the server signs with now.
 */
export function acceptOffer(context, actor, { offerId, shownHash, ownKey }) {
  requireHost(context, actor);
  requireServerOn(context);
  const offer = requireOffer(context, offerId);
  if (offer.endReason !== null || offer.expiresAt <= context.now) throw refuseGoneOffer();
  requireShown(offer, shownHash);
  if (!offer.isConfirmedByOther) {
    throw new RuleError(
      "not_confirmed_yet",
      `${offer.otherAccount.username} hasn't confirmed yet.`,
      "Send them the link, and confirm after they have.",
    );
  }
  if (offer.own.publicKey.x !== ownKey.x) {
    throw new RuleError(
      "own_key_changed",
      "The server has another key now than the one they confirmed.",
      "Make a new link, and send them that one.",
    );
  }
  requireDifferentSystems(context, offer.linkId, offer.own, offer.other);
  confirmLink(
    context,
    offer.linkId,
    {
      termsVersion: offer.termsVersion,
      address: offer.other.address,
      sender: offer.other.name,
      receiver: offer.own.name,
      publicKey: offer.other.publicKey,
      otherSignInId: offer.otherAccount.signInId,
    },
    ownKey,
  );
  endOffers(context, offer.linkId, "confirmed");
}

/**
 * @param {Context} context
 * @param {string} linkId
 * @param {EndReason} reason
 */
export function endOffers({ sql, now }, linkId, reason) {
  sql.exec(
    "UPDATE link_offers SET ended_at = ?, end_reason = ? WHERE link_id = ? AND ended_at IS NULL",
    now,
    reason,
    linkId,
  );
}

/**
 * Deletes links that nobody confirmed in time, with their names and keys. One that was refused stays
 * until its offer would have run out, so that the host sees why.
 * @param {Context} context
 */
export function deleteOldOffers({ sql, now }) {
  sql.exec(
    `DELETE FROM links WHERE EXISTS (SELECT 1 FROM link_offers WHERE link_id = links.id)
       AND NOT EXISTS (SELECT 1 FROM link_offers WHERE link_id = links.id AND expires_at > ?)
       AND NOT EXISTS (SELECT 1 FROM link_confirmations WHERE link_id = links.id)`,
    now,
  );
  // What a link was confirmed with stays, since it says whose GitHub account that was.
  sql.exec("DELETE FROM link_offers WHERE expires_at <= ? AND end_reason IS NOT 'confirmed'", now);
}

/**
 * When the next offer runs out.
 * @param {Context} context
 * @returns {number | null}
 */
export function findNextOfferEnd({ sql }) {
  const [{ due }] = sql
    .exec("SELECT MIN(expires_at) AS due FROM link_offers WHERE end_reason IS NOT 'confirmed'")
    .toArray();
  return due;
}
