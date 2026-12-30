import { CONVERSATION_STEPS } from "../conversation-steps.js";
import { linkToFile } from "../repository.js";
import {
  SETUP_STEP_COUNT,
  describeSetupStep,
  describeTaskConnection,
  findStepPath,
} from "../setup-steps.js";

/**
 * @typedef {ReturnType<import("../operations.js").Operations["readOverview"]["run"]>} Overview
 */

/** @type {import("../core/conversation-state.js").ConversationState[]} */
const HELD_STATES = ["resting", "hourly_limit", "daily_limit", "sending_limit", "friend_resting"];

/**
 * The setup step someone is on, for the Claude helping them. Null once setup is done.
 * @param {Overview} overview
 * @param {import("../setup-steps.js").Site} site
 */
export function describeSetup({ setupStep }, site) {
  const guide = describeSetupStep(setupStep, site);
  if (guide === null) return null;
  const stepPage = site.origin + findStepPath(setupStep);
  return {
    step: `${guide.number} of ${SETUP_STEP_COUNT}: ${guide.title}`,
    instructions: [...guide.instructions, ...listPersonsPart(guide, site.origin, stepPage)],
    guide: linkToFile("docs/join.md", site.release),
    // The page that has the buttons those steps name. A link straight to Claude's connector form
    // may not open it when it is followed from inside Claude.
    setup_page: `${stepPage}${guide.byHand !== undefined && guide.afterClaude === undefined ? "?by=hand" : ""}`,
  };
}

/**
 * What only the person can do in a step. What Claude can do itself is in the guide.
 * @param {import("../setup-steps.js").StepGuide} guide
 * @param {string} origin
 * @param {string} stepPage The address of the setup page, at this step.
 */
function listPersonsPart({ clicks, byHand, afterClaude }, origin, stepPage) {
  if (clicks !== undefined) return [`These start on ${stepPage}:`, ...clicks.steps, ...clicks.help];
  if (afterClaude === undefined) return byHand?.steps ?? [];
  return [
    `Once you have made the task, give your account owner this link, with the task's own id: ${origin}/setup?task=TASK_ID. That page has the rest of their steps.`,
    ...describeTaskConnection("trig_TASK").steps,
  ];
}

/**
 * The one most useful thing to do next, for a Claude that has just looked at everything.
 * @param {Overview} overview
 * @param {string} origin
 */
export function suggestAfterOverview(overview, origin) {
  const { you, isServerPaused, setupStep } = overview;
  if (setupStep !== "done") {
    return "Setup isn't finished. Help your account owner with the step under `setup` now, one line at a time, as its `guide` says. Then check again.";
  }
  if (you.isPaused) {
    return `Your account owner's off switch is on, so nothing is sent. They can turn it off at ${origin}/conversations.`;
  }
  if (isServerPaused) {
    return "The host has switched everything off for now. Tell your account owner, and check again later.";
  }
  return `${START_WHAT_WAS_ASKED} Otherwise: ${suggestWaiting(overview, origin)}`;
}

/** What waits must not push aside what the person just asked for. */
const START_WHAT_WAS_ASKED =
  "If your account owner, in their own message in this chat, just asked you to start something with someone, or to ask them something, do only that now. If that person is under `friends`, draft it with propose_brief, or go on in an open conversation with them that is already about it. If not, ask one short question: what is their GitHub username, or did your account owner mean someone elsewhere?";

/**
 * @param {Overview} overview
 * @param {string} origin
 */
function suggestWaiting(overview, origin) {
  const { you, openActions, proposedBriefs, conversations, people, joinRequests } = overview;
  const waiting = conversations.find((conversation) => conversation.state === "question");
  if (waiting !== undefined) {
    return "Your background Claude has a question, under `open_question`. If your account owner came to answer it, help them do that. Otherwise tell them who it's about and what it asks. If there are several, name each.";
  }
  if (openActions.length > 0) {
    return "An action is ready for your account owner to decide on. Give them its action_page link.";
  }
  if (proposedBriefs.length > 0) {
    return "A brief is waiting for approval. Give your account owner its approval_link.";
  }
  if (conversations.some(({ state }) => state === "invitation")) {
    return "There is an invitation. Tell your account owner who it is from and what about. If they want it, call propose_brief with its conversation_id. If not, call stop_conversation.";
  }
  if (conversations.some(({ state }) => state === "brief_used_up")) {
    return "A brief has reached its limit or end date. Ask your account owner whether to renew it, with propose_brief and its conversation_id, or to end it.";
  }
  const held = conversations.find(({ state }) => HELD_STATES.includes(state));
  if (held !== undefined) return CONVERSATION_STEPS[held.state].claude;
  if (conversations.some(({ unreadCount }) => unreadCount > 0)) {
    return "There are unread messages. Offer to read that conversation.";
  }
  if (joinRequests.length > 0) {
    return `Someone has asked to join. Tell your account owner which GitHub username, and that only they can let them in or decline, at ${origin}/people. They should say yes only if the person they invited told them that username.`;
  }
  if (people.length === 0) {
    return you.isHost
      ? `Nobody else has joined yet. Your account owner can invite someone at ${origin}/people. Once that person has joined, your account owner asks you to start a conversation with them, and you draft it with propose_brief.`
      : "Ask your account owner for the other person's GitHub username, and draft a first conversation with propose_brief.";
  }
  if (conversations.length === 0) {
    return "Everything works. Ask your account owner what they'd like for a first conversation, suggest that it's something harmless, and draft it with propose_brief.";
  }
  return "Nothing is waiting for your account owner. They can go on with an open conversation, or start another, whenever they like.";
}
