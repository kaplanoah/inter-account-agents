import { DAY_MS, LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { requireHost } from "./people.js";
import { checkWholeNumber } from "./plain-text.js";

/**
 * How long a conversation is kept after it ends. The host chooses it for conversations that start
 * from then on. Each one stores its own, so what people were told when it started stays true.
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 */

const SETTING = "conversation_life_days";

/**
 * The days a conversation that starts now is kept after it ends.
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
 * Deletes the conversations whose time is up, with everything in them. One that hasn't ended stays.
 * @param {Context} context
 */
export function deleteOldConversations({ sql, now }) {
  sql.exec(
    `DELETE FROM conversations WHERE status = 'ended' AND ended_at + ? * COALESCE(
       (SELECT days FROM conversation_lives WHERE conversation_id = conversations.id), ?) <= ?`,
    DAY_MS,
    LIMITS.defaultConversationLifeDays,
    now,
  );
}
