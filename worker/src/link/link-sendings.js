import { HOUR_MS } from "../core/limits.js";
import { readLinkMessage } from "./link-content.js";
import { recordOnLink } from "./link-log.js";
import { findOpenLink } from "./links.js";

/**
 * Messages on their way to a linked system. Each is tried until it arrives, is refused for good, or is
 * too old for the other side to take.
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {import("./link-delivery.js").DeliveryResult} DeliveryResult
 * @typedef {{ number: number, attempts: number, linkId: string, address: string, message: import("./a2a-requests.js").A2AMessage }} ClaimedSending
 */

const MINUTE_MS = 60_000;

/** How long to wait after each try. The last one repeats. */
const RETRY_MS = [MINUTE_MS, 5 * MINUTE_MS, 15 * MINUTE_MS, HOUR_MS];

/** Longer than a request may take. If the server stops halfway, the message is tried again then. */
const CLAIM_MS = 2 * MINUTE_MS;

const MOST_AT_ONCE = 10;

/**
 * Links that may send now. One that waits for its owner keeps its messages until it goes on.
 * @param {Context} context
 */
const listSendingLinks = (context) =>
  context.sql
    .exec("SELECT DISTINCT link_id FROM link_sendings WHERE status = 'waiting'")
    .toArray()
    .map(({ link_id: linkId }) => findOpenLink(context, linkId))
    .filter((open) => open !== null && !open.isPaused)
    .map((open) => /** @type {import("./links.js").OpenLink} */ (open));

/**
 * When the next message is due, or null if none can go.
 * @param {Context} context
 */
export function findNextSendingTime(context) {
  const times = listSendingLinks(context).map(
    ({ id }) =>
      context.sql
        .exec(
          "SELECT MIN(due_at) AS due FROM link_sendings WHERE link_id = ? AND status = 'waiting'",
          id,
        )
        .toArray()[0].due,
  );
  return times.length === 0 ? null : Math.min(...times);
}

/**
 * Leaves every message that is due for a little later.
 * @param {Context} context
 */
export function postponeSendings({ sql, now }) {
  sql.exec(
    "UPDATE link_sendings SET due_at = ? WHERE status = 'waiting' AND due_at <= ?",
    now + RETRY_MS[0],
    now,
  );
}

/**
 * Gives up on messages that can't arrive any more: too old, or written under what the owners have
 * since replaced or ended.
 * @param {Context} context
 */
export function endOldSendings(context) {
  const { sql, now } = context;
  const ended = [
    ...sql
      .exec(
        `UPDATE link_sendings SET status = 'failed', reason = 'EXPIRED'
         WHERE status = 'waiting' AND expires_at <= ? RETURNING link_id`,
        now,
      )
      .toArray(),
    ...sql
      .exec(
        `UPDATE link_sendings SET status = 'failed', reason = 'LINK_CHANGED'
         WHERE status = 'waiting' AND NOT EXISTS (
           SELECT 1 FROM link_confirmations WHERE number = confirmation AND ended_at IS NULL)
         RETURNING link_id`,
      )
      .toArray(),
  ];
  for (const { link_id: linkId } of ended) recordOnLink(context, linkId, "server", "sending_ended");
}

/**
 * Takes the messages that are due, so that nothing else sends them meanwhile. It has to run in a
 * transaction, after `endOldSendings`.
 * @param {Context} context
 * @returns {ClaimedSending[]}
 */
export function claimSendings(context) {
  const { sql, now } = context;
  return listSendingLinks(context)
    .flatMap((open) =>
      sql
        .exec(
          `SELECT link_sendings.number, attempts, body, message_id, address FROM link_sendings
             JOIN link_messages ON link_messages.number = link_sendings.number
             JOIN link_confirmations ON link_confirmations.number = confirmation
           WHERE link_sendings.link_id = ? AND status = 'waiting' AND due_at <= ?
           ORDER BY due_at, link_sendings.number LIMIT ?`,
          open.id,
          now,
          MOST_AT_ONCE,
        )
        .toArray()
        .map((row) => ({ ...row, linkId: open.id })),
    )
    .slice(0, MOST_AT_ONCE)
    .flatMap((/** @type {any} */ row) => {
      const place = {
        linkId: row.linkId,
        direction: /** @type {const} */ ("out"),
        messageId: row.message_id,
      };
      const stored = readLinkMessage(context, place, row.body);
      const attempts = row.attempts + 1;
      sql.exec(
        "UPDATE link_sendings SET attempts = ?, due_at = ? WHERE number = ?",
        attempts,
        now + CLAIM_MS,
        row.number,
      );
      if (stored === null) return [];
      const { number, linkId, address } = row;
      return [{ number, attempts, linkId, address, message: JSON.parse(stored) }];
    });
}

/**
 * Saves what came of a try, unless another try has started since.
 * @param {Context} context
 * @param {ClaimedSending} sending
 * @param {DeliveryResult} result
 */
export function recordSendingResult(context, { number, attempts, linkId }, result) {
  const { sql, now } = context;
  const isCurrent = "number = ? AND attempts = ? AND status = 'waiting'";
  if (result.is === "unclear") {
    const usual = RETRY_MS[Math.min(attempts, RETRY_MS.length) - 1];
    // Their wait can be longer than ours, never shorter, or they could keep this server busy.
    const wait = Math.max(usual, result.retryAfterMs ?? 0);
    sql.exec(
      `UPDATE link_sendings SET due_at = MIN(expires_at, ?) WHERE ${isCurrent}`,
      now + wait,
      number,
      attempts,
    );
    return;
  }
  const isSent = result.is === "sent";
  const saved = sql
    .exec(
      `UPDATE link_sendings SET status = ?, reason = ? WHERE ${isCurrent} RETURNING number`,
      isSent ? "sent" : "failed",
      isSent ? null : result.reason,
      number,
      attempts,
    )
    .toArray();
  if (saved.length > 0) {
    recordOnLink(context, linkId, "server", isSent ? "sending_arrived" : "sending_refused");
  }
}
