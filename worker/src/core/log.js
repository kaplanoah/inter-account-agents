import { LIMITS } from "./limits.js";

/**
 * How a request reached the core. `page` means a person did it on the website; `chat` is a
 * person's own Claude with the person there; `background` is their cloud task; `server` is the
 * server's own housekeeping.
 * @typedef {"chat" | "page" | "background" | "server"} Via
 * @typedef {{ personId: string, via: Via }} Actor
 * @typedef {object} Context
 * @property {import("./schema.js").Sql} sql
 * @property {number} now
 * @property {(conversationId: string) => Buffer | null} findKey
 * @property {string} [newConversationId] For a conversation that starts now. Its key is ready.
 */

/**
 * Records who did what, when, and in which conversation and brief, never any words.
 * @param {Context} context
 * @param {{ personId: string | null, via: Via }} actor
 * @param {string} action
 * @param {{ conversationId?: string | null, briefId?: string | null }} [about]
 */
export function recordInLog({ sql, now }, actor, action, about = {}) {
  sql.exec(
    `INSERT INTO log (at, person_id, via, action, conversation_id, brief_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    now,
    actor.personId,
    actor.via,
    action,
    about.conversationId ?? null,
    about.briefId ?? null,
  );
}

/**
 * Records a refusal, unless the same one was recorded a moment ago.
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} action
 */
export function recordRefusal(context, actor, action) {
  const recent = context.sql
    .exec(
      "SELECT 1 FROM log WHERE person_id = ? AND action = ? AND at > ? AND via = ? LIMIT 1",
      actor.personId,
      action,
      context.now - LIMITS.refusalLogGapMs,
      actor.via,
    )
    .toArray();
  if (recent.length === 0) recordInLog(context, actor, action);
}
