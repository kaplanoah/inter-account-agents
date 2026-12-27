import { findApprovedBrief } from "./brief-lookup.js";
import { listOtherParticipants } from "./membership.js";
import { findPerson, isServerPaused } from "./people.js";
import { findSetupStep } from "./setup.js";

/**
 * Where a conversation stands for one person, down to what is holding it up. Every state has words
 * for what to do about it in `conversation-steps.js`.
 * @typedef {"over" | "question" | "draft" | "invitation" | "waiting_for_approval" | "friend_finished" | "question_closed" | "brief_used_up" | "friends_brief_used_up" | "paused" | "server_paused" | "setup_needed" | "going"} ConversationState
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
 * @param {Context} context
 * @param {string} personId
 * @param {{ id: string, status: import("./membership.js").ConversationStatus, participant: { status: string } }} conversation
 * @returns {ConversationState}
 */
export function findConversationState(context, personId, { id, status, participant }) {
  if (status === "ended" || participant.status === "done") return "over";
  if (status === "draft") return "draft";
  if (status === "invited") {
    return participant.status === "invited" ? "invitation" : "waiting_for_approval";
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
  return findSetupStep(context, personId) === "done" ? "going" : "setup_needed";
}
