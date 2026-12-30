import { UNREADABLE_TEXT } from "../core/content.js";
import { LIMITS } from "../core/limits.js";
import { readLinkMessage } from "./link-content.js";
import { LINK_EXTENSION } from "./link-messages.js";

/**
 * The messages of a link, for its owner to read.
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {import("./link-messages.js").Details} Details
 * @typedef {{ status: "waiting" | "sent" | "failed", reason: string | null }} Delivery
 * @typedef {{ number: number, messageId: string, isFromYou: boolean, isByOwner: boolean, author: string | null, askedBy: string | null, isQuestion: boolean, text: string, storedAt: number, delivery: Delivery | null }} ThreadMessage
 *   `author` and `askedBy` are what the sending system says, and null when the message can't be read.
 *   Only what this side sends has a `delivery`. `isByOwner` is what the owner typed on the website: the
 *   server signs nothing else as a person's.
 */

/**
 * @param {Context} context
 * @param {string} linkId
 * @param {number} pagesBack
 * @returns {{ messages: ThreadMessage[], hasEarlierMessages: boolean }} Oldest first.
 */
export function readThread(context, linkId, pagesBack) {
  const rows = context.sql
    .exec(
      `SELECT link_messages.*, status, reason FROM link_messages
         LEFT JOIN link_sendings ON link_sendings.number = link_messages.number
       WHERE link_messages.link_id = ? ORDER BY link_messages.number DESC LIMIT ? OFFSET ?`,
      linkId,
      LIMITS.messagesPerRead + 1,
      pagesBack * LIMITS.messagesPerRead,
    )
    .toArray();
  return {
    messages: rows
      .slice(0, LIMITS.messagesPerRead)
      .reverse()
      .map((row) => describeMessage(context, row)),
    hasEarlierMessages: rows.length > LIMITS.messagesPerRead,
  };
}

/**
 * @param {Context} context
 * @param {import("../core/schema.js").Row} row
 * @returns {ThreadMessage}
 */
function describeMessage(context, row) {
  const { link_id: linkId, direction, message_id: messageId, body } = row;
  const stored = readLinkMessage(context, { linkId, direction, messageId }, body);
  const message =
    stored === null
      ? null
      : /** @type {import("./a2a-requests.js").A2AMessage} */ (JSON.parse(stored));
  const details = /** @type {Details | undefined} */ (message?.metadata[LINK_EXTENSION]);
  return {
    number: row.number,
    messageId,
    isFromYou: direction === "out",
    isByOwner: direction === "out" && details?.from.author.type === "person",
    author: details === undefined ? null : nameAuthor(details.from.author),
    askedBy: details?.from.on_behalf_of?.name ?? null,
    isQuestion: details?.kind === "ask",
    text: message?.parts[0].text ?? UNREADABLE_TEXT,
    storedAt: row.stored_at,
    delivery: direction === "out" ? { status: row.status, reason: row.reason } : null,
  };
}

/** @param {Details["from"]["author"]} author */
const nameAuthor = (author) => (author.type === "person" ? author.name : author.id);
