/**
 * How a request reached the core. A form or a page means a person answered it; `chat` is a
 * person's own Claude with the person there; `background` is their cloud task; `server` is the
 * server's own housekeeping.
 * @typedef {"chat" | "form" | "page" | "background" | "server"} Via
 * @typedef {{ personId: string, via: Via }} Actor
 * @typedef {{ sql: import("./schema.js").Sql, now: number }} Context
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
