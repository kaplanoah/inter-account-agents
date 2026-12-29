import { DAY_MS, LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { requireHost } from "./people.js";
import { checkWholeNumber } from "./plain-text.js";

/**
 * How long each message is kept, and a conversation after it ends. The host chooses it for
 * conversations that start from then on. Each one stores its own, so what people were told when it started stays true.
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 */

const SETTING = "conversation_life_days";

/**
 * The days for a conversation that starts now.
 * @param {Context} context
 */
export function readLifeDays({ sql }) {
  const [row] = sql.exec("SELECT value FROM settings WHERE name = ?", SETTING).toArray();
  return row === undefined ? LIMITS.defaultConversationLifeDays : Number(row.value);
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ days: number }} input
 */
export function setLifeDays(context, actor, { days }) {
  requireHost(context, actor);
  const checkedDays = checkWholeNumber(days, {
    name: "number of days",
    min: LIMITS.minConversationLifeDays,
    max: LIMITS.maxConversationLifeDays,
    fallback: LIMITS.defaultConversationLifeDays,
  });
  context.sql.exec(
    "INSERT OR REPLACE INTO settings (name, value) VALUES (?, ?)",
    SETTING,
    String(checkedDays),
  );
  recordInLog(context, actor, "set_conversation_life");
}

/**
 * Gives a new conversation the length that is set now.
 * @param {Context} context
 * @param {string} conversationId
 */
export function saveConversationLife(context, conversationId) {
  context.sql.exec(
    "INSERT INTO conversation_lives (conversation_id, days) VALUES (?, ?)",
    conversationId,
    readLifeDays(context),
  );
}

/**
 * A conversation from before lengths were stored has none, and is kept for the usual time.
 * @param {Context} context
 * @param {string} conversationId
 * @returns {number}
 */
export function findConversationLife({ sql }, conversationId) {
  const [row] = sql
    .exec("SELECT days FROM conversation_lives WHERE conversation_id = ?", conversationId)
    .toArray();
  return row?.days ?? LIMITS.defaultConversationLifeDays;
}

/**
 * SQL for the moment from which something in a conversation is too old to keep. It takes three
 * bindings: see `bindLife`.
 * @param {string} time
 * @param {string} conversationId
 */
const isTooOld = (time, conversationId) =>
  `${time} + ? * COALESCE(
     (SELECT days FROM conversation_lives WHERE conversation_id = ${conversationId}), ?) <= ?`;

/** @param {number} now */
const bindLife = (now) => [DAY_MS, LIMITS.defaultConversationLifeDays, now];

/**
 * Deletes what was written too long ago, also while its conversation goes on. The topic and the briefs
 * that hold now stay, because the conversation still runs on them.
 * @param {Context} context
 */
export function deleteOldContent({ sql, now }) {
  const life = bindLife(now);
  sql.exec(
    `DELETE FROM messages WHERE ${isTooOld("sent_at", "messages.conversation_id")}`,
    ...life,
  );
  sql.exec(
    `DELETE FROM questions
     WHERE ${isTooOld("COALESCE(answered_at, asked_at)", "questions.conversation_id")}`,
    ...life,
  );
  // An earlier version didn't store when it wrote a report, so that one counts from now.
  sql.exec(
    `INSERT OR IGNORE INTO reports (conversation_id, person_id, written_at, last_message)
     SELECT conversation_id, person_id, ?, 0 FROM participants WHERE note <> ''`,
    now,
  );
  // Someone who never answered has nothing left to answer, so their side is free to go on.
  sql.exec(
    `UPDATE participants SET note = '', next_step = '',
       status = CASE status WHEN 'needs_owner' THEN 'active' ELSE status END
     WHERE EXISTS (SELECT 1 FROM reports WHERE reports.person_id = participants.person_id
       AND reports.conversation_id = participants.conversation_id
       AND ${isTooOld("written_at", "reports.conversation_id")})`,
    ...life,
  );
  sql.exec(
    `DELETE FROM reports WHERE ${isTooOld("written_at", "reports.conversation_id")}`,
    ...life,
  );
  sql.exec(
    `DELETE FROM briefs WHERE (status IN ('replaced', 'declined')
         AND ${isTooOld("created_at", "briefs.conversation_id")})
       OR (status = 'ended' AND ${isTooOld("ends_at", "briefs.conversation_id")})`,
    ...life,
    ...life,
  );
  sql.exec(
    `DELETE FROM agreed_actions WHERE (status IN ('done', 'declined') OR starts_at <= ?)
       AND ${isTooOld("changed_at", "agreed_actions.conversation_id")}`,
    now,
    ...life,
  );
}

/**
 * Deletes the conversations whose time is up, with everything in them. One that hasn't ended stays.
 * @param {Context} context
 */
export function deleteOldConversations({ sql, now }) {
  sql.exec(
    `DELETE FROM conversations
     WHERE status = 'ended' AND ${isTooOld("ended_at", "conversations.id")}`,
    ...bindLife(now),
  );
}
