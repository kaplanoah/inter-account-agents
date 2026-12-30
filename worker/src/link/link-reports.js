import { UNREADABLE_TEXT } from "../core/content.js";
import { decryptText, encryptText } from "../core/encryption.js";

/**
 * The last thing a background Claude told its owner about a link. It wrote that after reading the other
 * side's words, so it's no more to be trusted than they are.
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {{ question: string | null, note: string, nextStep: string }} Report
 */

/** @param {string} linkId */
const listPlace = (linkId) => ["link_reports", "body", linkId];

/**
 * @param {Context} context
 * @param {string} linkId
 * @param {Report} report
 */
export function saveLinkReport({ sql, now, findKey }, linkId, report) {
  const key = findKey(linkId);
  if (key === null) throw new Error("A link's key is missing.");
  sql.exec(
    "INSERT OR REPLACE INTO link_reports (link_id, body, made_at) VALUES (?, ?, ?)",
    linkId,
    encryptText(JSON.stringify(report), key, listPlace(linkId)),
    now,
  );
}

/**
 * @param {Context} context
 * @param {string} linkId
 * @returns {(Report & { madeAt: number }) | null}
 */
export function readLinkReport({ sql, findKey }, linkId) {
  const [row] = sql.exec("SELECT * FROM link_reports WHERE link_id = ?", linkId).toArray();
  if (row === undefined) return null;
  const key = findKey(linkId);
  const body = key === null ? null : decryptText(row.body, key, listPlace(linkId));
  const report =
    body === null ? { question: null, note: UNREADABLE_TEXT, nextStep: "" } : JSON.parse(body);
  return { ...report, madeAt: row.made_at };
}
