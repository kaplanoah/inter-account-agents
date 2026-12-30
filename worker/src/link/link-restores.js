import { pauseLink } from "./links.js";

/**
 * Notices when the database was put back to an earlier time, which Cloudflare can do for 30 days. It
 * would bring back a replaced key, a pause that had not started yet, and removed text.
 *
 * A number goes up with each change that must not be undone, in the database and in KV, which isn't put
 * back. A higher number in KV means that the database is from before. Then every link waits for its owner.
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {Pick<import("../conversation-keys.js").KeyNamespace, "get" | "put">} MarkNamespace
 */

const MARK = "link-changes";

/** @param {Context} context */
export function readMark({ sql }) {
  const [row] = sql.exec("SELECT value FROM link_marks WHERE name = ?", MARK).toArray();
  return /** @type {number} */ (row?.value ?? 0);
}

/**
 * @param {Context} context
 * @param {number} value
 */
function saveMark({ sql }, value) {
  sql.exec("INSERT OR REPLACE INTO link_marks (name, value) VALUES (?, ?)", MARK, value);
}

/** @param {MarkNamespace} namespace */
async function readSavedMark(namespace) {
  const value = Number((await namespace.get([MARK])).get(MARK) ?? 0);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error("The mark in KV isn't a number.");
  return value;
}

/**
 * Compares both numbers, and pauses every link if the database was put back. It has to come before
 * anything that raises the number, or that would hide it. It throws when KV can't be read.
 * @param {Context & { transact: (run: () => void) => void }} context
 * @param {MarkNamespace} namespace
 */
export async function pauseAfterRestore(context, namespace) {
  const saved = await readSavedMark(namespace);
  context.transact(() => {
    if (saved <= readMark(context)) return;
    const links = context.sql.exec("SELECT id FROM links WHERE ended_at IS NULL").toArray();
    for (const { id } of links) pauseLink(context, id, "restored");
    saveMark(context, saved);
  });
}

/**
 * Makes a change that lets less through, such as a pause or an end. It holds at once, whether KV
 * answers or not. `saveMarkOutside` has to follow, and to be tried again until it works.
 * @param {Context & { transact: (run: () => void) => void }} context
 * @param {() => void} change
 */
export function restrictLinks(context, change) {
  context.transact(() => {
    change();
    saveMark(context, readMark(context) + 1);
  });
}

/**
 * Brings KV up to the database's number, after checking that the database is the newer one.
 * @param {Context & { transact: (run: () => void) => void }} context
 * @param {MarkNamespace} namespace
 */
export async function saveMarkOutside(context, namespace) {
  await pauseAfterRestore(context, namespace);
  const mark = readMark(context);
  if (mark > (await readSavedMark(namespace))) await namespace.put(MARK, String(mark));
}

/**
 * Makes a change that lets more through, such as confirming a key or ending a pause. KV comes first, so
 * that stopping halfway looks like a restore, which pauses.
 * @param {Context & { transact: (run: () => void) => void }} context
 * @param {MarkNamespace} namespace
 * @param {() => void} change
 */
export async function widenLinks(context, namespace, change) {
  await pauseAfterRestore(context, namespace);
  const mark = readMark(context) + 1;
  await namespace.put(MARK, String(mark));
  context.transact(() => {
    change();
    saveMark(context, Math.max(mark, readMark(context)));
  });
}
