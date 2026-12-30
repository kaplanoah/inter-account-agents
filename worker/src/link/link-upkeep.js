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
import { deliverLinkMessage } from "./link-delivery.js";
import {
  claimSendings,
  endOldSendings,
  findNextSendingTime,
  postponeSendings,
  recordSendingResult,
} from "./link-sendings.js";
import {
  claimLinkStarts,
  findInstructionsVersion,
  listDueOwners,
  postponeLinkStarts,
} from "./link-starts.js";
import { readInstructions } from "./instructions.js";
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
  if (readNewestMark(context) === savedMark) return savedMark;
  return saveMarkOutside(context, namespace);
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

/**
 * Takes the starts that are due, once it's certain that the database wasn't put back and that each
 * owner's Instructions can be read. Otherwise they wait, and use up nothing.
 * @param {() => LinkContext} openContext
 * @param {{ namespace: KeyNamespace, instructionKeys: Keys }} outside
 * @returns {Promise<import("./link-starts.js").LinkStart[]>}
 */
export async function claimDueLinkStarts(openContext, { namespace, instructionKeys }) {
  const owners = listDueOwners(openContext());
  if (owners.length === 0) return [];
  /** @type {Map<string, string | null>} */
  const versions = new Map();
  for (const personId of owners) {
    const version = findInstructionsVersion(openContext(), personId);
    try {
      await pauseAfterRestore(openContext(), namespace);
      const { isReadable } = await readInstructions(openContext(), instructionKeys, personId);
      if (isReadable) versions.set(personId, version);
      else postponeLinkStarts(openContext(), personId);
    } catch (error) {
      logProblem("Reading what a link's background Claude needs failed", error);
      postponeLinkStarts(openContext(), personId);
    }
  }
  const claiming = openContext();
  return claiming.transact(() => claimLinkStarts(claiming, versions));
}

/**
 * Sends the messages that are due. While KV can't be read they wait, because a database that was put
 * back must not send anything until the owner has looked.
 * @param {() => LinkContext} openContext
 * @param {{ namespace: KeyNamespace, keys: Keys, fetcher: typeof fetch }} outside
 */
export async function sendDueLinkMessages(openContext, { namespace, keys, fetcher }) {
  const context = openContext();
  if ((findNextSendingTime(context) ?? Infinity) > context.now) return;
  try {
    await pauseAfterRestore(context, namespace);
    const links = context.sql.exec("SELECT id FROM links WHERE ended_at IS NULL").toArray();
    await keys.load(
      links.map(({ id }) => id),
      openContext().now,
    );
  } catch (error) {
    logProblem("Reading what a link needs failed", error);
    postponeSendings(openContext());
    return;
  }
  const claiming = openContext();
  const sendings = claiming.transact(() => {
    endOldSendings(claiming);
    return claimSendings(claiming);
  });
  await Promise.all(
    sendings.map(async (/** @type {import("./link-sendings.js").ClaimedSending} */ sending) => {
      const result = await deliverLinkMessage(sending, fetcher);
      const saving = openContext();
      saving.transact(() => recordSendingResult(saving, sending, result));
    }),
  );
}
