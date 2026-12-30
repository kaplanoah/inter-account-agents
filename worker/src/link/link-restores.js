import { randomUUID } from "node:crypto";
import { DAY_MS, HOUR_MS } from "../core/limits.js";
import { pauseLink } from "./links.js";

/**
 * Notices when the database was put back to an earlier time, which Cloudflare can do for 30 days. It
 * would bring back a replaced key, undo a pause, and return removed text.
 *
 * Each change that must not be undone gets a random mark. The database lists the marks, and KV, which
 * isn't put back, holds the newest. If the database doesn't know the one in KV, it's from before that
 * change. Then every link waits for its owner. A count wouldn't do, because changes made after the
 * database was put back would catch up with it.
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {Context & { transact: (run: () => void) => void }} WritableContext
 * @typedef {Pick<import("../conversation-keys.js").KeyNamespace, "get" | "put">} MarkNamespace
 */

const NEWEST_MARK = "link-mark";

/** KV can show the mark before for a minute or so, so each stays for a while once another follows. */
const MARK_LIFE_MS = DAY_MS;

/**
 * @param {Context} context
 * @returns {{ mark: string, made_at: number } | null}
 */
function findNewestMark({ sql }) {
  const [row] = sql
    .exec("SELECT mark, made_at FROM link_marks ORDER BY number DESC LIMIT 1")
    .toArray();
  return /** @type {{ mark: string, made_at: number } | undefined} */ (row) ?? null;
}

/** @param {Context} context */
export const readNewestMark = (context) => findNewestMark(context)?.mark ?? null;

/**
 * @param {Context} context
 * @param {string} mark
 */
function saveMark({ sql, now }, mark) {
  sql.exec("INSERT INTO link_marks (mark, made_at) VALUES (?, ?)", mark, now);
}

/**
 * @param {Context} context
 * @param {string} mark
 */
const isKnown = ({ sql }, mark) =>
  sql.exec("SELECT 1 FROM link_marks WHERE mark = ?", mark).toArray().length > 0;

/** @param {MarkNamespace} namespace */
const readMarkOutside = async (namespace) =>
  (await namespace.get([NEWEST_MARK])).get(NEWEST_MARK) ?? null;

/**
 * Pauses every link if the database was put back. It throws when KV can't be read.
 * @param {WritableContext} context
 * @param {MarkNamespace} namespace
 * @returns {Promise<string | null>} The mark in KV.
 */
export async function pauseAfterRestore(context, namespace) {
  const outside = await readMarkOutside(namespace);
  context.transact(() => {
    if (outside === null || isKnown(context, outside)) return;
    const links = context.sql.exec("SELECT id FROM links WHERE ended_at IS NULL").toArray();
    for (const { id } of links) pauseLink(context, id, "restored");
    // Known from now on, so that a link its owner has resumed isn't paused again.
    saveMark(context, outside);
  });
  return outside;
}

/**
 * Makes a change that lets less through, such as a pause or an end. It holds at once, whether KV
 * answers or not. `saveMarkOutside` has to follow, and to be tried again until it works.
 * @param {WritableContext} context
 * @param {() => void} change
 */
export function restrictLinks(context, change) {
  context.transact(() => {
    change();
    markLinkChange(context);
  });
}

/**
 * Marks a change to a link, in the transaction that makes it.
 * @param {Context} context
 */
export const markLinkChange = (context) => saveMark(context, randomUUID());

/**
 * Marks a change that also stops links, such as an off switch, in the transaction that makes it. A
 * server without links needs no marks.
 * @param {Context} context
 */
export function markChange(context) {
  const links = context.sql.exec("SELECT 1 FROM links LIMIT 1").toArray();
  if (links.length > 0) markLinkChange(context);
}

/**
 * Makes a new mark while messages come in, but at most once an hour, because KV takes only so many
 * changes a day. So a database put back by an hour or more shows, even if nothing else has changed.
 * @param {WritableContext} context
 */
export function markNewMessage(context) {
  const newest = findNewestMark(context);
  if (newest === null || context.now - newest.made_at >= HOUR_MS) restrictLinks(context, () => {});
}

/**
 * Puts the database's newest mark in KV, once it's certain that the database wasn't put back. Only one
 * may run at a time, or an older mark could replace a newer one.
 * @param {WritableContext} context
 * @param {MarkNamespace} namespace
 * @returns {Promise<string | null>} The mark that is in KV now.
 */
export async function saveMarkOutside(context, namespace) {
  const outside = await pauseAfterRestore(context, namespace);
  let saved = outside;
  let newest = readNewestMark(context);
  while (newest !== null && newest !== saved) {
    await namespace.put(NEWEST_MARK, newest);
    saved = newest;
    // Another change may have been made while KV was saving this one.
    newest = readNewestMark(context);
  }
  deleteOldMarks(context, outside);
  return saved;
}

/**
 * Deletes marks that KV can no longer show: those from before the mark that it held just now, once a
 * newer one has been there for long enough.
 * @param {Context} context
 * @param {string | null} outside
 */
function deleteOldMarks({ sql, now }, outside) {
  sql.exec(
    `DELETE FROM link_marks
     WHERE number < (SELECT MAX(number) FROM link_marks WHERE made_at <= ?)
       AND number < (SELECT number FROM link_marks WHERE mark = ?)`,
    now - MARK_LIFE_MS,
    outside,
  );
}

/**
 * Makes a change that lets more through, such as confirming a key or ending a pause. Its mark is in
 * both places before the change is made, so stopping halfway leaves the change unmade. The database
 * gets the mark first, because a message that comes meanwhile must not find an unknown one in KV.
 * @param {WritableContext} context
 * @param {MarkNamespace} namespace
 * @param {() => void} change
 */
export async function widenLinks(context, namespace, change) {
  await pauseAfterRestore(context, namespace);
  const mark = randomUUID();
  context.transact(() => saveMark(context, mark));
  await namespace.put(NEWEST_MARK, mark);
  context.transact(change);
}
