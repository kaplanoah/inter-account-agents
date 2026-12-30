import { listOpenActions } from "./agreed-actions.js";
import { findApprovedBrief } from "./brief-lookup.js";
import { findHeldTurn } from "./holds.js";
import { isInvitationAnnounced } from "./invitation-notices.js";
import { listOtherParticipants } from "./membership.js";
import { findPerson, isServerPaused } from "./people.js";
import { findSetupStep } from "./setup.js";

/**
 * Where a conversation stands for one person, down to what is holding it up. Every state has words
 * for what to do about it in `conversation-steps.js`.
 * @typedef {"over" | "question" | "draft" | "invitation" | "waiting_for_approval" | "friend_to_tell" | "friend_finished" | "question_closed" | "brief_used_up" | "friends_brief_used_up" | "paused" | "server_paused" | "setup_needed" | "resting" | "hourly_limit" | "daily_limit" | "sending_limit" | "friend_resting" | "action_waiting" | "going" | "quiet"} ConversationState
 * @typedef {import("./log.js").Context} Context
 */

/**
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} personId
 */
function canStillSend(context, conversationId, personId) {
  const brief = findApprovedBrief(context, conversationId, personId);
  return brief !== null && brief.endsAt > context.now && brief.messagesUsed < brief.messageLimit;
}

/**
 * Whether a background Claude is at work in a conversation, or about to be.
 * @param {Context} context
 * @param {string} conversationId
 */
function isAnyoneBusy({ sql, now }, conversationId) {
  const [{ is_busy: isBusy }] = sql
    .exec(
      `SELECT EXISTS (SELECT 1 FROM turns WHERE conversation_id = ?1 AND expires_at > ?2)
         OR EXISTS (SELECT 1 FROM wakeups WHERE conversation_id = ?1 AND status = 'waiting')
         AS is_busy`,
      conversationId,
      now,
    )
    .toArray();
  return isBusy === 1;
}

/**
 * What someone can still decide or have done from a conversation.
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} personId
 */
export const findOpenAction = (context, conversationId, personId) =>
  listOpenActions(context, { personId, via: "server" }).find(
    (action) => action.conversationId === conversationId,
  ) ?? null;

/**
 * When a conversation that is held up goes on by itself: once the first held side is tried again.
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} personId
 */
export function findResumeTime(context, conversationId, personId) {
  const everyone = [{ id: personId }, ...listOtherParticipants(context, conversationId, personId)];
  for (const { id } of everyone) {
    const hold = findHeldTurn(context, conversationId, id);
    if (hold !== null) return hold.until;
  }
  return null;
}

/**
 * @param {Context} context
 * @param {string} personId
 * @param {{ id: string, status: import("./membership.js").ConversationStatus, participant: { status: string } }} conversation
 * @returns {ConversationState}
 */
export function findConversationState(context, personId, { id, status, participant }) {
  if (status === "ended" || participant.status === "done") {
    return findOpenAction(context, id, personId) === null ? "over" : "action_waiting";
  }
  if (status === "draft") return "draft";
  if (status === "invited") {
    if (participant.status === "invited") return "invitation";
    const isEveryoneTold = listOtherParticipants(context, id, personId).every((friend) =>
      isInvitationAnnounced(context, { conversationId: id, personId: friend.id }),
    );
    return isEveryoneTold ? "waiting_for_approval" : "friend_to_tell";
  }
  if (status === "closing") {
    // Their Claude stopped at its question, so it is not started again to write a report.
    return participant.status === "needs_owner" ? "question_closed" : "friend_finished";
  }
  if (participant.status === "needs_owner") return "question";
  if (!canStillSend(context, id, personId)) return "brief_used_up";
  const friends = listOtherParticipants(context, id, personId);
  if (!friends.every((friend) => canStillSend(context, id, friend.id))) {
    return "friends_brief_used_up";
  }
  if (findPerson(context, personId)?.isPaused) return "paused";
  if (isServerPaused(context)) return "server_paused";
  if (findSetupStep(context, personId) !== "done") return "setup_needed";
  const hold = findHeldTurn(context, id, personId);
  if (hold !== null) return hold.reason === "broken" ? "resting" : hold.reason;
  const isFriendHeld = friends.some((friend) => findHeldTurn(context, id, friend.id) !== null);
  if (isFriendHeld) return "friend_resting";
  if (findOpenAction(context, id, personId) !== null) return "action_waiting";
  return isAnyoneBusy(context, id) ? "going" : "quiet";
}
