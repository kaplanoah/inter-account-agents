import { findApprovedBrief } from "./brief-lookup.js";
import { LIMITS } from "./limits.js";
import { findPerson, isServerPaused } from "./people.js";
import { createSecret, hashSecret } from "./secrets.js";

/**
 * A background Claude that has said its piece can keep its chat open until the other side answers.
 * Its turn is over meanwhile, so its code does nothing. Only the server ends the wait: it opens that
 * turn again when there is something new, and the chat hears so the next time it asks.
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {{ conversationId: string, personId: string }} Side
 */

/**
 * Lets a chat wait in place of its finished turn. Null if this person has too many waiting already,
 * and then a new chat starts instead. Otherwise the wait's id, which only its app is told.
 * @param {Context} context
 * @param {Side} side
 * @param {{ codeHash: string, brief: import("./brief-lookup.js").Brief }} turn
 */
export function startWait({ sql, now }, { conversationId, personId }, { codeHash, brief }) {
  const [{ others }] = sql
    .exec(
      `SELECT COUNT(*) AS others FROM waits
       WHERE person_id = ? AND conversation_id <> ? AND ends_at > ? AND checked_at > ?`,
      personId,
      conversationId,
      now,
      now - LIMITS.waitSilenceMs,
    )
    .toArray();
  if (others >= LIMITS.maxWaitsPerPerson) return null;
  const id = createSecret();
  sql.exec(
    `INSERT OR REPLACE INTO waits (person_id, conversation_id, brief_id, code_hash, id_hash,
       checked_at, ends_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    personId,
    conversationId,
    brief.id,
    codeHash,
    hashSecret(id),
    now,
    Math.min(now + LIMITS.waitMs, brief.endsAt),
  );
  return id;
}

/**
 * What a waiting chat hears when it asks. An unknown wait, or someone else's, is simply over.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ id: string }} input
 * @returns {"waiting" | "news" | "over"}
 */
export function checkWait(context, { personId }, { id }) {
  const { sql, now } = context;
  // Hearing that it's over would start the Claude again, which an off switch promises not to do.
  if (isServerPaused(context) || findPerson(context, personId)?.isPaused) return "waiting";
  const [wait] = sql
    .exec(
      `UPDATE waits SET checked_at = ? WHERE id_hash = ? AND person_id = ? AND ends_at > ?
       RETURNING is_woken`,
      now,
      hashSecret(id),
      personId,
      now,
    )
    .toArray();
  if (wait === undefined) return "over";
  return wait.is_woken === 1 ? "news" : "waiting";
}

/**
 * Stops one wait, at the request of the app that waits.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ id: string }} input
 */
export function cancelWait({ sql }, { personId }, { id }) {
  sql.exec("DELETE FROM waits WHERE id_hash = ? AND person_id = ?", hashSecret(id), personId);
}

/**
 * Opens the turn of a waiting chat again, if that chat still asks. Otherwise its wait is dropped, and
 * a new chat has to start.
 * @param {Context} context
 * @param {Side} side
 * @returns {boolean} Whether the chat is told.
 */
export function wakeWaitingChat(context, side) {
  const { sql, now } = context;
  const { conversationId, personId } = side;
  const [wait] = sql
    .exec(
      `SELECT * FROM waits WHERE conversation_id = ? AND person_id = ? AND is_woken = 0
         AND ends_at > ? AND checked_at > ?`,
      conversationId,
      personId,
      now,
      now - LIMITS.waitSilenceMs,
    )
    .toArray();
  if (
    wait === undefined ||
    findApprovedBrief(context, conversationId, personId)?.id !== wait.brief_id
  ) {
    endWait(context, side);
    return false;
  }
  sql.exec(
    "UPDATE waits SET is_woken = 1 WHERE conversation_id = ? AND person_id = ?",
    conversationId,
    personId,
  );
  sql.exec(
    `INSERT OR REPLACE INTO turns (code_hash, person_id, conversation_id, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    wait.code_hash,
    personId,
    conversationId,
    now,
    now + LIMITS.turnStartMs,
  );
  return true;
}

/**
 * Takes the turn back from a chat that was told of something new and never opened it, so that a new
 * chat can have it. A chat that has begun its lock check gets a little longer.
 * @param {Context} context
 * @param {Side} side
 * @returns {number | null} Until when the chat still has its turn, if it does.
 */
export function endMissedWait(context, side) {
  const { sql, now } = context;
  const { conversationId, personId } = side;
  const [missed] = sql
    .exec(
      `SELECT turns.last_seen_at FROM waits LEFT JOIN turns USING (code_hash)
       WHERE waits.conversation_id = ? AND waits.person_id = ? AND is_woken = 1`,
      conversationId,
      personId,
    )
    .toArray();
  if (missed === undefined) return null;
  const until = (missed.last_seen_at ?? 0) + LIMITS.turnSilenceMs;
  if (until > now) return until;
  sql.exec(
    "DELETE FROM turns WHERE conversation_id = ? AND person_id = ?",
    conversationId,
    personId,
  );
  endWait(context, side);
  return null;
}

/**
 * @param {Context} context
 * @param {Side} side
 */
export function endWait({ sql }, { conversationId, personId }) {
  sql.exec(
    "DELETE FROM waits WHERE conversation_id = ? AND person_id = ?",
    conversationId,
    personId,
  );
}

/**
 * Ends every wait in a conversation that has ended.
 * @param {Context} context
 * @param {string} conversationId
 */
export function endWaitsInConversation({ sql }, conversationId) {
  sql.exec("DELETE FROM waits WHERE conversation_id = ?", conversationId);
}

/**
 * Ends all of someone's waits, or everyone's.
 * @param {Context} context
 * @param {string} [personId]
 */
export function endAllWaits({ sql }, personId) {
  sql.exec("DELETE FROM waits WHERE ?1 IS NULL OR person_id = ?1", personId ?? null);
}
