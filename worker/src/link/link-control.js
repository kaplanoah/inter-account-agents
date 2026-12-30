import { requireHost } from "../core/people.js";
import { RuleError } from "../core/rule-error.js";
import { endOffers, findShownOffer } from "./link-offers.js";
import { recordOnLink } from "./link-log.js";
import { markLinkChange } from "./link-restores.js";
import { letClaudeAnswer, stopAnswering } from "./link-answering.js";
import { deleteLink, endLink, findOpenLink, pauseLink, resumeLink } from "./links.js";
import { readPublicKey } from "./signed-json.js";

/**
 * What the host does with linked systems on the website.
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {import("../core/log.js").Actor} Actor
 * @typedef {import("./links.js").PauseReason} PauseReason
 * @typedef {import("./signed-json.js").PublicKey} PublicKey
 * @typedef {{ name: string, address: string, publicKey: PublicKey, ownName: string, ownKey: PublicKey }} Confirmed
 * @typedef {{ id: string, name: string, isEnded: boolean, pauses: PauseReason[], confirmed: Confirmed | null, offer: import("./link-offers.js").Offer | null, account: import("./link-offers.js").Account }} System
 *   `offer` is what is still to confirm, or was refused.
 */

const refuseUnknownSystem = () =>
  new RuleError(
    "system_not_found",
    "There is no linked system like that.",
    "Look at your linked systems again. It may have been deleted.",
  );

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} linkId
 */
export function requireOwnLink(context, actor, linkId) {
  requireHost(context, actor);
  const [row] = context.sql
    .exec("SELECT * FROM links WHERE id = ? AND owner_id = ?", linkId, actor.personId)
    .toArray();
  if (row === undefined) throw refuseUnknownSystem();
  return row;
}

/**
 * @param {Context} context
 * @param {import("../core/schema.js").Row} row
 * @returns {System}
 */
function describeSystem(context, { id, name, ended_at: endedAt }) {
  const { sql } = context;
  const [confirmed] = sql
    .exec(
      `SELECT * FROM link_confirmations JOIN link_own_keys ON confirmation = number
       WHERE link_id = ? ORDER BY number DESC LIMIT 1`,
      id,
    )
    .toArray();
  const [offered] = sql
    .exec(
      `SELECT other_sign_in_id, other_username FROM link_offers
       WHERE link_id = ? ORDER BY rowid DESC LIMIT 1`,
      id,
    )
    .toArray();
  const pauses = sql
    .exec("SELECT reason FROM link_pauses WHERE link_id = ? ORDER BY reason", id)
    .toArray();
  return {
    id,
    name,
    isEnded: endedAt !== null,
    pauses: pauses.map(({ reason }) => reason),
    confirmed: confirmed === undefined ? null : readConfirmed(confirmed),
    account: { signInId: offered.other_sign_in_id, username: offered.other_username },
    offer: endedAt === null ? findShownOffer(context, id) : null,
  };
}

/**
 * @param {import("../core/schema.js").Row} row
 * @returns {Confirmed}
 */
const readConfirmed = (row) => ({
  name: row.sender,
  address: row.address,
  publicKey: requireKey(row.public_key),
  ownName: row.receiver,
  ownKey: requireKey(row.own_key),
});

/** @param {string} x */
function requireKey(x) {
  const publicKey = readPublicKey({ kty: "OKP", crv: "Ed25519", x });
  if (publicKey === null) throw new Error("A stored key isn't one.");
  return publicKey;
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @returns {System[]}
 */
export function listSystems(context, actor) {
  requireHost(context, actor);
  return context.sql
    .exec("SELECT * FROM links WHERE owner_id = ? ORDER BY created_at", actor.personId)
    .toArray()
    .map((row) => describeSystem(context, row));
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ linkId: string }} input
 */
export const readSystem = (context, actor, { linkId }) =>
  describeSystem(context, requireOwnLink(context, actor, linkId));

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ linkId: string }} input
 */
export function pauseSystem(context, actor, { linkId }) {
  requireOwnLink(context, actor, linkId);
  pauseLink(context, linkId, "owner");
  markLinkChange(context);
}

/**
 * Lets messages through again. It has to be marked before: see `widenLinks`.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ linkId: string, reason: string }} input
 */
export function resumeSystem(context, actor, { linkId, reason }) {
  requireOwnLink(context, actor, linkId);
  resumeLink(context, linkId, reason === "restored" ? "restored" : "owner");
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ linkId: string }} input
 */
export function endSystem(context, actor, { linkId }) {
  requireOwnLink(context, actor, linkId);
  endLink(context, linkId, "page");
  markLinkChange(context);
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ linkId: string }} input
 */
export function deleteSystem(context, actor, { linkId }) {
  requireOwnLink(context, actor, linkId);
  deleteLink(context, linkId);
  markLinkChange(context);
}

/**
 * Lets the host's background Claude answer. It has to be marked before: see `widenLinks`.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ linkId: string }} input
 */
export function letSystemBeAnswered(context, actor, { linkId }) {
  requireOwnLink(context, actor, linkId);
  if (findOpenLink(context, linkId) === null) {
    throw new RuleError(
      "link_not_usable",
      "That system isn't linked right now, so your Claude can't answer it.",
      "Its page says what is missing.",
    );
  }
  letClaudeAnswer(context, linkId);
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ linkId: string }} input
 */
export function stopAnsweringSystem(context, actor, { linkId }) {
  requireOwnLink(context, actor, linkId);
  stopAnswering(context, linkId);
  markLinkChange(context);
}

/**
 * Takes back what the other owner was asked to confirm. What both confirmed before stays.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ linkId: string }} input
 */
export function cancelSystemOffer(context, actor, { linkId }) {
  requireOwnLink(context, actor, linkId);
  endOffers(context, linkId, "cancelled");
  recordOnLink(context, linkId, "page", "cancel_offer");
  markLinkChange(context);
}
