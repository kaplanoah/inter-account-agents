import { randomUUID } from "node:crypto";
import { DAY_MS, HOUR_MS } from "../core/limits.js";
import { checkPlainText } from "../core/plain-text.js";
import { RuleError } from "../core/rule-error.js";
import { writeCanonicalJson } from "./canonical-json.js";
import { encryptLinkMessage } from "./link-content.js";
import { LINK_LIMITS } from "./link-limits.js";
import { recordLinkRefusal, recordOnLink } from "./link-log.js";
import { MAX_CLOCK_LEAD_MS, MESSAGE_LIFE_MS } from "./link-messages.js";
import { findOpenLink } from "./links.js";

/**
 * What happens to a message once its signature is known to be right.
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {import("./links.js").OpenLink} OpenLink
 * @typedef {import("./link-messages.js").LinkMessage} LinkMessage
 * @typedef {"NOT_ACCEPTED" | "ID_REUSED" | "TERMS_CHANGED" | "WRONG_THREAD" | "PAUSED" | "LIMIT_REACHED" | "TEXT_REFUSED" | "UNAVAILABLE"} ReceiveProblem
 * @typedef {{ isAccepted: true, receiptId: string, isNew: boolean } | { isAccepted: false, reason: ReceiveProblem, retryAfterMs?: number }} ReceiveAnswer
 *   With `retryAfterMs`, the same message can come again then.
 */

const RECEIVED = "receive_message";
const UNAVAILABLE_RETRY_MS = 60_000;

const COUNTED_WINDOWS = [
  { most: LINK_LIMITS.messagesPerHour, windowMs: HOUR_MS },
  { most: LINK_LIMITS.messagesPerDay, windowMs: DAY_MS },
];

/**
 * Stores a message whose signature was checked with `checkedLink`, or says why not. It has to run in a
 * transaction, so that no two messages pass a limit together.
 * @param {Context} context
 * @param {OpenLink} checkedLink
 * @param {{ received: import("./a2a-requests.js").A2AMessage, message: LinkMessage, hash: string }} signed
 *   The message as it came, what's in it, and its hash.
 * @returns {ReceiveAnswer}
 */
export function storeReceivedMessage(context, checkedLink, { received, message, hash }) {
  // The key may have been replaced, or the link ended, while the signature was being checked.
  const open = findOpenLink(context, checkedLink.id);
  if (open === null || open.confirmation !== checkedLink.confirmation) {
    return { isAccepted: false, reason: "NOT_ACCEPTED" };
  }
  const earlier = findEarlierReceipt(context, open.id, message.messageId);
  if (earlier?.hash === hash) {
    return { isAccepted: true, receiptId: earlier.receiptId, isNew: false };
  }
  const key = context.findKey(open.id);
  const problem =
    earlier === null
      ? findProblem(context, open, message)
      : { reason: /** @type {const} */ ("ID_REUSED") };
  if (problem !== null) {
    recordLinkRefusal(context, open.id, problem.reason);
    return { isAccepted: false, ...problem };
  }
  if (key === null) {
    return { isAccepted: false, reason: "UNAVAILABLE", retryAfterMs: UNAVAILABLE_RETRY_MS };
  }
  return {
    isAccepted: true,
    receiptId: save(context, open.id, key, { received, message, hash }),
    isNew: true,
  };
}

/**
 * What was answered to an earlier message with this id. Its hash is null once only the message is left,
 * because then it's too old to come again, and nothing new may use its id.
 * @param {Context} context
 * @param {string} linkId
 * @param {string} messageId
 */
function findEarlierReceipt({ sql }, linkId, messageId) {
  const [row] = sql
    .exec(
      "SELECT hash, receipt_id FROM link_message_ids WHERE link_id = ? AND message_id = ?",
      linkId,
      messageId,
    )
    .toArray();
  if (row !== undefined) return { hash: row.hash, receiptId: row.receipt_id };
  const old = sql
    .exec(
      "SELECT 1 FROM link_messages WHERE link_id = ? AND direction = 'in' AND message_id = ?",
      linkId,
      messageId,
    )
    .toArray();
  return old.length === 0 ? null : { hash: null, receiptId: null };
}

/**
 * @param {Context} context
 * @param {OpenLink} open
 * @param {LinkMessage} message
 * @returns {{ reason: ReceiveProblem, retryAfterMs?: number } | null}
 */
function findProblem(context, open, message) {
  if (message.details.terms_version !== open.termsVersion) return { reason: "TERMS_CHANGED" };
  if (message.contextId !== open.threadId) return { reason: "WRONG_THREAD" };
  if (open.isPaused) return { reason: "PAUSED", retryAfterMs: LINK_LIMITS.pauseRetryMs };
  const waitMs = findLimitWait(context, open.id);
  if (waitMs !== null) return { reason: "LIMIT_REACHED", retryAfterMs: waitMs };
  return hasOnlyPlainText(message) ? null : { reason: "TEXT_REFUSED" };
}

/**
 * How long until the link may bring another message, or null if it may now.
 * @param {Context} context
 * @param {string} linkId
 */
function findLimitWait({ sql, now }, linkId) {
  const waits = COUNTED_WINDOWS.flatMap(({ most, windowMs }) =>
    sql
      .exec(
        `SELECT at FROM link_log WHERE link_id = ? AND action = ? AND at > ?
         ORDER BY at DESC LIMIT 1 OFFSET ?`,
        linkId,
        RECEIVED,
        now - windowMs,
        most - 1,
      )
      .toArray()
      .map(({ at }) => at + windowMs - now),
  );
  return waits.length === 0 ? null : Math.max(...waits);
}

/** @param {LinkMessage} message */
function hasOnlyPlainText({ text, details }) {
  const { author, on_behalf_of: asker } = details.from;
  const names = [author, asker].flatMap((writer) =>
    writer?.type === "person" ? [writer.name] : [],
  );
  // The check leaves out spaces around the text, but they are stored too.
  if (text.length > LINK_LIMITS.textLength) return false;
  try {
    checkPlainText(text, { name: "message", maxLength: LINK_LIMITS.textLength });
    for (const name of names) {
      checkPlainText(name, { name: "name", maxLength: 40, isOneLine: true });
    }
    return true;
  } catch (error) {
    if (error instanceof RuleError) return false;
    throw error;
  }
}

/**
 * @param {Context} context
 * @param {string} linkId
 * @param {Buffer} key
 * @param {{ received: import("./a2a-requests.js").A2AMessage, message: LinkMessage, hash: string }} signed
 */
function save(context, linkId, key, { received, message, hash }) {
  const { sql, now } = context;
  const { messageId, details } = message;
  const receiptId = randomUUID();
  const place = { linkId, direction: /** @type {const} */ ("in"), messageId };
  sql.exec(
    `INSERT INTO link_messages (link_id, direction, message_id, body, stored_at)
     VALUES (?, 'in', ?, ?, ?)`,
    linkId,
    messageId,
    encryptLinkMessage(key, place, writeCanonicalJson(received)),
    now,
  );
  sql.exec(
    `INSERT INTO link_message_ids (link_id, message_id, hash, receipt_id, keep_until)
     VALUES (?, ?, ?, ?, ?)`,
    linkId,
    messageId,
    hash,
    receiptId,
    Date.parse(details.sent_at) + MESSAGE_LIFE_MS + MAX_CLOCK_LEAD_MS,
  );
  recordOnLink(context, linkId, "link", RECEIVED);
  return receiptId;
}
