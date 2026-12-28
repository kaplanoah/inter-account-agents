import { readContent } from "./content.js";
import { listOtherParticipants, openTopic } from "./membership.js";
import { findConversationLife } from "./retention.js";
import { RuleError } from "./rule-error.js";

/**
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {{ id: string, conversationId: string, topic: string, friends: { name: string, username: string | null }[], isInvitation: boolean, status: string, goal: string, mayShare: string, mayAgree: string, messageLimit: number, messagesUsed: number, endsAt: number, lifeDays: number, draftShare: string | null }} Brief
 */

/**
 * What a chat drafted to share along with a brief, while its owner hasn't decided.
 * @param {Context} context
 * @param {string} briefId
 */
function findDraftShare(context, briefId) {
  const [row] = context.sql
    .exec("SELECT * FROM shares WHERE brief_id = ? AND status = 'proposed'", briefId)
    .toArray();
  if (row === undefined) return null;
  const place = { conversationId: row.conversation_id, ownerId: row.id };
  return readContent(context, { ...place, column: "shared_text" }, row.shared_text);
}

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
  const place = { conversationId: row.conversation_id, ownerId: row.id };
  return {
    id: row.id,
    conversationId: row.conversation_id,
    topic: openTopic(context, { ...row, id: row.conversation_id }),
    friends: listOtherParticipants(context, row.conversation_id, actor.personId).map(
      ({ name, username }) => ({ name, username }),
    ),
    isInvitation: row.created_by !== actor.personId,
    status: row.status,
    goal: readContent(context, { ...place, column: "goal" }, row.goal),
    mayShare: readContent(context, { ...place, column: "may_share" }, row.may_share),
    mayAgree: readContent(context, { ...place, column: "may_agree" }, row.may_agree),
    messageLimit: row.message_limit,
    messagesUsed: row.messages_used,
    endsAt: row.ends_at,
    lifeDays: findConversationLife(context, row.conversation_id),
    draftShare: findDraftShare(context, row.id),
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
