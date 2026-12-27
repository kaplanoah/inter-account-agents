import { SETUP_STEP_COUNT, describeSetupStep } from "../setup-steps.js";

/**
 * @typedef {import("../core/conversations.js").ConversationSummary} ConversationSummary
 * @typedef {ReturnType<import("../operations.js").Operations["readOverview"]["run"]>} Overview
 */

/**
 * The setup step someone is on, for the Claude helping them. Null once setup is done.
 * @param {Overview} overview
 * @param {string} origin
 */
export function describeSetup({ setupStep }, origin) {
  const guide = describeSetupStep(setupStep, origin);
  if (guide === null) return null;
  return {
    step: `${guide.number} of ${SETUP_STEP_COUNT}: ${guide.title}`,
    instructions: guide.instructions,
    ...(guide.link && { link: new URL(guide.link.href, origin).href }),
    setup_page: `${origin}/setup`,
  };
}

/**
 * The one most useful thing to do next, for a Claude that has just looked at everything.
 * @param {Overview} overview
 * @param {string} origin
 */
export function suggestAfterOverview(overview, origin) {
  const { you, isServerPaused, setupStep, proposedBriefs, conversations, people } = overview;
  if (setupStep !== "done") {
    return "Setup isn't finished. Help your person with the step under `setup` now, then check again.";
  }
  if (you.isPaused) {
    return `Your person's off switch is on, so nothing is sent. They can turn it off at ${origin}/.`;
  }
  if (isServerPaused) {
    return "The host has switched everything off for now. Tell your person, and check again later.";
  }
  const waiting = conversations.find((conversation) => conversation.yourStatus === "needs_owner");
  if (waiting !== undefined) {
    return "Your background Claude has a question. Read that conversation, and ask your person.";
  }
  if (proposedBriefs.length > 0) {
    return "A brief is waiting for approval. Give your person its approval_link.";
  }
  if (conversations.some(isUnansweredInvitation)) {
    return "There is an invitation. Tell your person who it is from and what about. If they want it, call propose_brief with its conversation_id. If not, call stop_conversation.";
  }
  if (conversations.some(({ unreadCount }) => unreadCount > 0)) {
    return "There are unread messages. Offer to read that conversation.";
  }
  if (people.length === 0) {
    return you.isHost
      ? `Nobody else has joined yet. Your person can invite a friend at ${origin}/people.`
      : "Nobody else has joined yet. Check again once your person's friend has.";
  }
  if (conversations.length === 0) {
    return "Everything works. Suggest a first conversation about something harmless, like picking a movie, and draft it with propose_brief.";
  }
  return "Nothing is waiting for your person. They can start another conversation whenever they like.";
}

/** @param {ConversationSummary} conversation */
const isUnansweredInvitation = ({ status, yourStatus }) =>
  status === "invited" && yourStatus === "invited";

/** @param {ConversationSummary} conversation */
export function suggestAfterReading(conversation) {
  const { status, yourStatus } = conversation;
  if (status === "ended" || yourStatus === "done") {
    return "It is over. Tell your person how it went. More to say takes a new conversation.";
  }
  if (yourStatus === "needs_owner") {
    return "Ask your person the question in the note. Then either send_message with their answer, or propose_brief with this conversation_id so your background Claude can go on.";
  }
  if (isUnansweredInvitation(conversation)) {
    return "Ask your person whether they want this. If so, call propose_brief with this conversation_id. If not, call stop_conversation.";
  }
  if (status === "draft") return "It starts once your person approves the brief.";
  if (status === "invited") return "It starts once the friend approves their own brief.";
  return "It is going on by itself. Your person can leave it, step in with send_message, or end it with stop_conversation.";
}
