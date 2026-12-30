import { LIMITS } from "../core/limits.js";
import { logProblem } from "../problem-log.js";
import { readConnectionId, openLinkMessage } from "./link-messages.js";
import {
  markNewMessage,
  pauseAfterRestore,
  readNewestMark,
  saveMarkOutside,
} from "./link-restores.js";
import { findOpenLink } from "./links.js";
import { storeReceivedMessage } from "./receive-link-message.js";

/**
 * What links need from outside the database: their keys, and the mark that shows whether the database
 * was put back.
 * @typedef {import("../core/log.js").Context & { transact: (run: () => any) => any }} LinkContext
 * @typedef {import("../conversation-keys.js").ConversationKeys} Keys
 * @typedef {import("../conversation-keys.js").KeyNamespace} KeyNamespace
 * @typedef {{ isAccepted: false, reason: "NOT_ACCEPTED" | "EXPIRED" | "DATED_AHEAD", retryAfterMs?: undefined }} SignatureRefusal
 * @typedef {import("./receive-link-message.js").ReceiveAnswer | SignatureRefusal} LinkAnswer
 */

const UNAVAILABLE_RETRY_MS = 60_000;

/**
 * Checks and stores a message for a link. Until its signature is known to be right, the answer never
 * depends on whether the link exists, so nothing outside the database is asked before that.
 * @param {() => LinkContext} openContext Gives the time as it is then, since every wait takes some.
 * @param {{ namespace: KeyNamespace, keys: Keys }} outside
 * @param {import("./a2a-requests.js").A2AMessage} received
 * @returns {Promise<LinkAnswer>}
 */
export async function receiveLinkMessage(openContext, { namespace, keys }, received) {
  const context = openContext();
  const open = findOpenLink(context, readConnectionId(received));
  const opened = await openLinkMessage(received, { link: open?.link ?? null, now: context.now });
  if (!opened.isAccepted) return opened;
  if (open === null) return { isAccepted: false, reason: "NOT_ACCEPTED" };
  try {
    await pauseAfterRestore(openContext(), namespace);
    await keys.load([open.id], openContext().now);
  } catch (error) {
    logProblem("Reading what a link needs failed", error);
    return { isAccepted: false, reason: "UNAVAILABLE", retryAfterMs: UNAVAILABLE_RETRY_MS };
  }
  const storing = openContext();
  const answer = storing.transact(() =>
    storeReceivedMessage(storing, open, { received, message: opened.message, hash: opened.hash }),
  );
  if (answer.isAccepted && answer.isNew) markNewMessage(storing);
  return answer;
}

/**
 * Finishes outside the database what was changed in it: the mark, and keys to delete. Whatever fails is
 * still to do the next time.
 * @param {LinkContext} context
 * @param {{ namespace: KeyNamespace, keys: Keys, savedMark: string | null }} outside `savedMark` is
 *   the last one known to be in KV, so that most calls ask KV nothing.
 * @returns {Promise<string | null>} The mark that is in KV now.
 */
export async function finishLinkChanges(context, { namespace, keys, savedMark }) {
  await deleteUnusedLinkKeys(context, keys);
  const mark = readNewestMark(context);
  if (mark === savedMark) return savedMark;
  await saveMarkOutside(context, namespace);
  return readNewestMark(context);
}

/**
 * @param {LinkContext} context
 * @param {Keys} keys
 */
async function deleteUnusedLinkKeys({ sql, now }, keys) {
  const unused = sql
    .exec(
      `SELECT link_id FROM link_unused_keys WHERE delete_at <= ? AND NOT EXISTS (
         SELECT 1 FROM links WHERE id = link_id)`,
      now,
    )
    .toArray();
  for (const { link_id: linkId } of unused) {
    const retryAt = now + LIMITS.keyRetryMs;
    sql.exec("UPDATE link_unused_keys SET delete_at = ? WHERE link_id = ?", retryAt, linkId);
    await keys.delete(linkId);
    sql.exec("DELETE FROM link_unused_keys WHERE link_id = ?", linkId);
  }
}
