import { readContent } from "./content.js";
import { refuseUnknownConversation } from "./rule-error.js";

/**
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {"draft" | "invited" | "open" | "closing" | "ended"} ConversationStatus
 */

/**
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} personId
 */
export function findParticipant(context, conversationId, personId) {
  const [row] = context.sql
    .exec(
      `SELECT participants.*, written_at FROM participants
         LEFT JOIN reports USING (conversation_id, person_id)
       WHERE conversation_id = ? AND person_id = ?`,
      conversationId,
      personId,
    )
    .toArray();
  if (row === undefined) return null;
  const place = { conversationId, ownerId: personId };
  return {
    status: /** @type {"invited" | "active" | "needs_owner" | "done"} */ (row.status),
    note: readContent(context, { ...place, column: "note" }, row.note),
    nextStep: readContent(context, { ...place, column: "next_step" }, row.next_step),
    reportedAt: /** @type {number | null} */ (row.written_at),
    personReadTo: /** @type {number} */ (row.person_read_to),
    backgroundReadTo: /** @type {number} */ (row.background_read_to),
  };
}

/**
 * @param {Context} context
 * @param {import("./schema.js").Row} conversation
 */
export const openTopic = (context, { id, created_by: ownerId, topic }) =>
  readContent(context, { conversationId: id, column: "topic", ownerId }, topic);

/**
 * The conversation, for someone in it. A draft is its writer's alone until they approve it.
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} conversationId
 */
export function requireConversation(context, actor, conversationId) {
  const [row] = context.sql
    .exec("SELECT * FROM conversations WHERE id = ?", conversationId)
    .toArray();
  const participant = findParticipant(context, conversationId, actor.personId);
  if (
    row === undefined ||
    participant === null ||
    (row.status === "draft" && row.created_by !== actor.personId)
  ) {
    throw refuseUnknownConversation();
  }
  return {
    id: /** @type {string} */ (row.id),
    topic: openTopic(context, row),
    createdBy: /** @type {string} */ (row.created_by),
    status: /** @type {ConversationStatus} */ (row.status),
    participant,
  };
}

/**
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} personId
 */
export function listOtherParticipants({ sql }, conversationId, personId) {
  return sql
    .exec(
      `SELECT people.id, name, username FROM participants JOIN people ON people.id = participants.person_id
         LEFT JOIN usernames ON usernames.person_id = people.id
       WHERE conversation_id = ? AND people.id <> ? ORDER BY name`,
      conversationId,
      personId,
    )
    .toArray()
    .map((row) => ({
      id: /** @type {string} */ (row.id),
      name: /** @type {string} */ (row.name),
      username: /** @type {string | null} */ (row.username),
    }));
}
