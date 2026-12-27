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
