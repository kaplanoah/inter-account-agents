import { CHAT_CONNECTOR } from "./connector-names.js";
import { writeSessionLink } from "./session-link.js";

/**
 * How an agreed action is put to a person and to their own Claude, in one place, so what someone
 * approves is what their Claude is asked to do.
 * @typedef {import("./core/agreed-actions.js").AgreedAction} AgreedAction
 */

/** @type {Record<import("./core/agreed-actions.js").ActionKind, { noun: string, question: string, task: string }>} */
export const ACTION_KINDS = {
  calendar_event: {
    noun: "event",
    question: "Add this to your calendar?",
    task: "Add one event to your account owner's own calendar. If the same event is already there, leave it and count this as done.",
  },
  reminder: {
    noun: "reminder",
    question: "Set this reminder?",
    task: "Set one reminder for your account owner, with a reminder tool or as an event in their own calendar. If the same one is already there, leave it and count this as done.",
  },
};

/** @param {AgreedAction} action */
export function writeActionTime({ startsAt, endsAt, timeZone }) {
  const format = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone,
  });
  const when = endsAt === null ? format.format(startsAt) : format.formatRange(startsAt, endsAt);
  return `${when} (${timeZone})`;
}

/**
 * What someone sends their own Claude, in a new session. It holds no words from the conversation.
 * @param {string} actionId
 */
export const writeActionRequest = (actionId) =>
  `Use ${CHAT_CONNECTOR} to carry out the action I approved: call carry_out_action with action_id ${actionId}.`;

/**
 * Opens a new Claude session with the request filled in.
 * @param {string} actionId
 */
export const writeActionLink = (actionId) => writeSessionLink(writeActionRequest(actionId));
