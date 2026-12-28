import { CONVERSATION_STEPS } from "../conversation-steps.js";
import { linkToFile } from "../repository.js";
import { SETUP_STEP_COUNT, describeSetupStep } from "../setup-steps.js";

/**
 * @typedef {ReturnType<import("../operations.js").Operations["readOverview"]["run"]>} Overview
 */

/** @type {import("../core/conversation-state.js").ConversationState[]} */
const HELD_STATES = ["resting", "daily_limit", "friend_resting"];

/**
 * The setup step someone is on, for the Claude helping them. Null once setup is done.
 * @param {Overview} overview
 * @param {import("../setup-steps.js").Site} site
 */
export function describeSetup({ setupStep }, site) {
  const { origin } = site;
  const guide = describeSetupStep(setupStep, site);
  if (guide === null) return null;
  const { instructions, byHand, here } = guide;
  // What Claude can do itself is in the guide, so it hears only the person's own part from here.
  const steps = here?.steps ?? byHand?.steps ?? [];
  // The page that has the buttons those steps name. A link straight to Claude's connector form may
  // not open it when it is followed from inside Claude.
  const setupPage = here?.steps === undefined && byHand !== undefined ? "/setup?by=hand" : "/setup";
  return {
    step: `${guide.number} of ${SETUP_STEP_COUNT}: ${guide.title}`,
    instructions: [...instructions, ...steps, ...(byHand?.help ?? [])],
    guide: linkToFile("docs/join.md", site.release),
    setup_page: origin + setupPage,
  };
}

/**
 * The one most useful thing to do next, for a Claude that has just looked at everything.
 * @param {Overview} overview
 * @param {string} origin
 */
export function suggestAfterOverview(overview, origin) {
  const {
    you,
    isServerPaused,
    setupStep,
    openActions,
    proposedBriefs,
    conversations,
    people,
    joinRequests,
  } = overview;
  if (setupStep !== "done") {
    return "Setup isn't finished. Help your account owner with the step under `setup` now, one line at a time, as its `guide` says. Then check again.";
  }
  if (you.isPaused) {
    return `Your account owner's off switch is on, so nothing is sent. They can turn it off at ${origin}/conversations.`;
  }
  if (isServerPaused) {
    return "The host has switched everything off for now. Tell your account owner, and check again later.";
  }
  const waiting = conversations.find((conversation) => conversation.state === "question");
  if (waiting !== undefined) {
    return "Your background Claude has a question. Read that conversation, and ask your account owner.";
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
    return `Someone has asked to join. Tell your account owner which GitHub username, and that only they can let them in or decline, at ${origin}/people. They should say yes only if their friend told them that username.`;
  }
  if (people.length === 0) {
    return you.isHost
      ? `Nobody else has joined yet. Your account owner can invite a friend at ${origin}/people.`
      : "Ask your account owner for their friend's GitHub username, and draft a first conversation with propose_brief.";
  }
  if (conversations.length === 0) {
    return "Everything works. Suggest a first conversation about something harmless, like picking a movie, and draft it with propose_brief.";
  }
  return "Nothing is waiting for your account owner. They can start another conversation whenever they like.";
}
