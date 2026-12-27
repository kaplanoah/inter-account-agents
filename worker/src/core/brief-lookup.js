import { listOtherParticipants } from "./membership.js";
import { RuleError } from "./rule-error.js";

/**
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {{ id: string, conversationId: string, topic: string, friends: { name: string, username: string | null }[], isInvitation: boolean, status: string, goal: string, mayShare: string, mayAgree: string, messageLimit: number, messagesUsed: number, endsAt: number }} Brief
 */

/**
 * One of the asker's own briefs. Nobody can read anyone else's.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ briefId: string }} input
 * @returns {Brief}
 */
export function readBrief(context, actor, { briefId }) {
  const [row] = context.sql
    .exec(
      `SELECT briefs.*, topic, created_by FROM briefs
       JOIN conversations ON conversations.id = conversation_id
       WHERE briefs.id = ? AND person_id = ?`,
      briefId,
      actor.personId,
    )
    .toArray();
  if (row === undefined) {
    throw new RuleError(
      "not_found",
      "You have no brief with that id.",
      "It may have expired unapproved. Ask Claude to draft it again.",
    );
  }
  return {
    id: row.id,
    conversationId: row.conversation_id,
    topic: row.topic,
    friends: listOtherParticipants(context, row.conversation_id, actor.personId).map(
      ({ name, username }) => ({ name, username }),
    ),
    isInvitation: row.created_by !== actor.personId,
    status: row.status,
    goal: row.goal,
    mayShare: row.may_share,
    mayAgree: row.may_agree,
    messageLimit: row.message_limit,
    messagesUsed: row.messages_used,
    endsAt: row.ends_at,
  };
}

/**
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} personId
 */
export function findApprovedBrief(context, conversationId, personId) {
  const [row] = context.sql
    .exec(
      `SELECT id FROM briefs WHERE conversation_id = ? AND person_id = ? AND status = 'approved'`,
      conversationId,
      personId,
    )
    .toArray();
  if (row === undefined) return null;
  return readBrief(context, { personId, via: "server" }, { briefId: row.id });
}
