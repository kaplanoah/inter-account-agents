import { randomUUID } from "node:crypto";
import { checkPlainText } from "../core/plain-text.js";
import { RuleError } from "../core/rule-error.js";
import { writeCanonicalJson } from "./canonical-json.js";
import { noteOwnerWrote } from "./link-answering.js";
import { encryptLinkMessage } from "./link-content.js";
import { LINK_LIMITS } from "./link-limits.js";
import { findLimitWait, recordOnLink } from "./link-log.js";
import { MESSAGE_LIFE_MS, makeLinkMessage } from "./link-messages.js";
import { markNewMessage } from "./link-restores.js";
import { findOpenLink } from "./links.js";

/**
 * Writes this server's own messages for a link. Each is signed and stored first, and sent after, so
 * that every try sends the same bytes.
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {import("./link-upkeep.js").LinkContext} LinkContext
 * @typedef {import("./link-messages.js").Details["from"]} From
 * @typedef {{ linkId: string, text: string, kind: "say" | "ask", author: From["author"], askedBy?: From["on_behalf_of"], inReplyTo?: string, via: import("./link-log.js").LinkVia, check?: (context: LinkContext) => void, onSaved?: (context: LinkContext) => void }} Draft
 *   `author` is a person only when that person typed the words on the website, and `via` is how
 *   the server was really asked. `check` can refuse, in the transactions that take a number and that
 *   save the message, and `onSaved` runs in the second.
 */

const SENT = "send_message";
const MINUTE_MS = 60_000;

/**
 * @param {() => LinkContext} openContext Gives the time as it is then.
 * @param {{ keys: import("./link-upkeep.js").Keys, signingKey: import("./signed-json.js").SigningKey }} outside
 * @param {Draft} draft
 * @returns {Promise<{ isAllowed: true, value: { messageId: string } } | { isAllowed: false, code: string, message: string, next: string }>}
 */
export async function writeLinkMessage(openContext, { keys, signingKey }, draft) {
  try {
    const messageId = await write(openContext, keys, signingKey, draft);
    return { isAllowed: true, value: { messageId } };
  } catch (error) {
    if (!(error instanceof RuleError)) throw error;
    return { isAllowed: false, code: error.code, message: error.message, next: error.next };
  }
}

/**
 * @param {() => LinkContext} openContext
 * @param {import("./link-upkeep.js").Keys} keys
 * @param {import("./signed-json.js").SigningKey} signingKey
 * @param {Draft} draft
 */
async function write(openContext, keys, signingKey, draft) {
  const { linkId, kind, author, askedBy, inReplyTo, via, check, onSaved } = draft;
  const text = checkPlainText(draft.text, { name: "message", maxLength: LINK_LIMITS.textLength });
  await keys.load([linkId], openContext().now);
  const starting = openContext();
  const { open, sequence } = starting.transact(() => {
    check?.(starting);
    const usable = requireSendingLink(starting, linkId, inReplyTo);
    // The other system would refuse a key that its owner never confirmed.
    if (usable.ownKey !== signingKey.publicKey.x) throw refuseUnusableLink();
    return { open: usable, sequence: takeSequence(starting, linkId) };
  });
  const messageId = randomUUID();
  const message = await makeLinkMessage(
    {
      messageId,
      contextId: open.threadId,
      text,
      sentAt: starting.now,
      details: {
        connection_id: linkId,
        terms_version: open.termsVersion,
        sequence,
        from: {
          orchestration: open.link.receiver,
          author,
          ...(askedBy !== undefined && { on_behalf_of: askedBy }),
        },
        to: open.link.sender,
        kind,
        ...(inReplyTo !== undefined && { in_reply_to: inReplyTo }),
      },
    },
    signingKey,
  );
  const storing = openContext();
  storing.transact(() => {
    check?.(storing);
    // Signing takes a moment, in which the link may have been paused, ended, or confirmed again, or
    // other messages may have used up the limit.
    const current = requireSendingLink(storing, linkId, inReplyTo);
    if (current.confirmation !== open.confirmation) throw refuseUnusableLink();
    save(storing, current, {
      messageId,
      body: writeCanonicalJson(message),
      sentAt: starting.now,
      via,
    });
    onSaved?.(storing);
  });
  markNewMessage(storing);
  return messageId;
}

const refuseUnusableLink = () =>
  new RuleError(
    "link_not_usable",
    "That connection can't be used right now. Nothing was sent.",
    "The linked system's page on the website says why.",
  );

/**
 * @param {Context} context
 * @param {string} linkId
 * @param {string | undefined} inReplyTo
 */
function requireSendingLink(context, linkId, inReplyTo) {
  const open = findOpenLink(context, linkId);
  if (open === null || context.findKey(linkId) === null) throw refuseUnusableLink();
  if (open.isPaused) {
    throw new RuleError(
      "link_paused",
      "That connection is paused. Nothing was sent.",
      "The pause can be ended on the website.",
    );
  }
  const waitMs = findLimitWait(context, linkId, SENT);
  if (waitMs !== null) {
    throw new RuleError(
      "sending_limit",
      "That's the most messages this connection may send for now. Nothing was sent.",
      `Send it again in ${Math.ceil(waitMs / MINUTE_MS)} min.`,
    );
  }
  if (inReplyTo !== undefined && !hasReceived(context, linkId, inReplyTo)) {
    throw new RuleError(
      "unknown_message",
      "The other side sent no message with that id. Nothing was sent.",
      "Leave the id out, or read the messages again for the right one.",
    );
  }
  return open;
}

/**
 * @param {Context} context
 * @param {string} linkId
 * @param {string} messageId
 */
const hasReceived = ({ sql }, linkId, messageId) =>
  sql
    .exec(
      "SELECT 1 FROM link_messages WHERE link_id = ? AND direction = 'in' AND message_id = ?",
      linkId,
      messageId,
    )
    .toArray().length > 0;

/**
 * The next number for this side's messages. One that isn't used in the end leaves a gap, which is
 * fine: numbers are only for sorting.
 * @param {Context} context
 * @param {string} linkId
 * @returns {number}
 */
function takeSequence({ sql }, linkId) {
  const [{ last }] = sql
    .exec(
      `INSERT INTO link_sequences (link_id, last) VALUES (?, 1)
       ON CONFLICT (link_id) DO UPDATE SET last = last + 1 RETURNING last`,
      linkId,
    )
    .toArray();
  return last;
}

/**
 * @param {Context} context
 * @param {import("./links.js").OpenLink} open
 * @param {{ messageId: string, body: string, sentAt: number, via: import("./link-log.js").LinkVia }} signed
 */
function save(context, open, { messageId, body, sentAt, via }) {
  const { sql, now } = context;
  const key = context.findKey(open.id);
  if (key === null) throw refuseUnusableLink();
  const place = { linkId: open.id, direction: /** @type {const} */ ("out"), messageId };
  const [{ number }] = sql
    .exec(
      `INSERT INTO link_messages (link_id, direction, message_id, body, stored_at)
       VALUES (?, 'out', ?, ?, ?) RETURNING number`,
      open.id,
      messageId,
      encryptLinkMessage(key, place, body),
      now,
    )
    .toArray();
  sql.exec(
    `INSERT INTO link_sendings (number, link_id, confirmation, status, attempts, due_at, expires_at)
     VALUES (?, ?, ?, 'waiting', 0, ?, ?)`,
    number,
    open.id,
    open.confirmation,
    now,
    sentAt + MESSAGE_LIFE_MS,
  );
  recordOnLink(context, open.id, via, SENT);
  if (via === "page") noteOwnerWrote(context, open.id);
}
