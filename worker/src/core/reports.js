import { encryptContent } from "./content.js";

/**
 * What a background Claude last told its owner: how it went, or what it needs from them. A new one
 * replaces it, because the conversation goes on.
 * @typedef {import("./log.js").Context} Context
 * @typedef {{ conversationId: string, personId: string }} Side
 */

/**
 * @param {Context} context
 * @param {string} conversationId
 * @returns {number}
 */
function findNewestMessage({ sql }, conversationId) {
  const [{ newest }] = sql
    .exec(
      "SELECT COALESCE(MAX(number), 0) AS newest FROM messages WHERE conversation_id = ?",
      conversationId,
    )
    .toArray();
  return newest;
}

/**
 * @param {Context} context
 * @param {Side} side
 * @param {{ status: "active" | "needs_owner" | "done", note: string, nextStep: string }} report
 */
export function saveReport(context, { conversationId, personId }, { status, note, nextStep }) {
  const { sql, now } = context;
  const place = { conversationId, ownerId: personId };
  sql.exec(
    `UPDATE participants SET status = ?, note = ?, next_step = ?
     WHERE conversation_id = ? AND person_id = ?`,
    status,
    encryptContent(context, { ...place, column: "note" }, note),
    encryptContent(context, { ...place, column: "next_step" }, nextStep),
    conversationId,
    personId,
  );
  sql.exec(
    `INSERT OR REPLACE INTO reports (conversation_id, person_id, written_at, last_message)
     VALUES (?, ?, ?, ?)`,
    conversationId,
    personId,
    now,
    findNewestMessage(context, conversationId),
  );
}

/**
 * Whether someone's Claude has told them how it went, and nothing was said since.
 * @param {Context} context
 * @param {Side} side
 */
export function isReportCurrent(context, { conversationId, personId }) {
  return (
    context.sql
      .exec(
        `SELECT 1 FROM reports JOIN participants USING (conversation_id, person_id)
         WHERE conversation_id = ? AND person_id = ? AND status = 'active' AND note <> ''
           AND last_message >= ?`,
        conversationId,
        personId,
        findNewestMessage(context, conversationId),
      )
      .toArray().length > 0
  );
}
