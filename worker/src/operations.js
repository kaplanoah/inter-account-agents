import {
  approveAction,
  declineAction,
  finishAction,
  listOpenActions,
  readAction,
  startAction,
} from "./core/agreed-actions.js";
import {
  approveBrief,
  countNewConversation,
  declineBrief,
  listProposedBriefs,
  proposeBrief,
} from "./core/briefs.js";
import { readBrief } from "./core/brief-lookup.js";
import {
  deleteConversation,
  listConversations,
  readConversation,
  stopConversation,
} from "./core/conversations.js";
import { findHold } from "./core/holds.js";
import { answerInvitationNotice } from "./core/invitation-notices.js";
import {
  approveJoinRequest,
  cancelJoinLink,
  declineJoinRequest,
  listJoinLinks,
  listJoinRequests,
  makeJoinLink,
} from "./core/join-requests.js";
import { recordRefusal } from "./core/log.js";
import { sendMessage } from "./core/messages.js";
import { setPaused, setServerPaused } from "./core/off-switch.js";
import {
  countFriendLookup,
  invitePerson,
  isServerPaused,
  listEveryone,
  listPeople,
  readHostName,
  removePerson,
  requireActivePerson,
} from "./core/people.js";
import { readLifeDays, setLifeDays } from "./core/retention.js";
import {
  cancelSystemOffer,
  deleteSystem,
  endSystem,
  pauseSystem,
  stopAnsweringSystem,
} from "./link/link-control.js";
import { markChange } from "./link/link-restores.js";
import { endLinksOf } from "./link/links.js";
import { RuleError } from "./core/rule-error.js";
import { findSetupStep, forgetConnections, saveConnection, startSetupAgain } from "./core/setup.js";
import { answerTaskTest, failTaskTest, startTaskTest } from "./core/task-tests.js";
import {
  countEmptyWait,
  finishTurn,
  openTurn,
  readNewMessages,
  sendTurnMessage,
  startGuardCheck,
} from "./core/turns.js";
import { cancelWait, checkWait } from "./core/waits.js";
import { forgetWakeSettings, hasWakeSettings, saveWakeSettings } from "./core/wakeups.js";
import { endEverySession } from "./core/web-sessions.js";

/**
 * @typedef {import("./core/log.js").Context} Context
 * @typedef {import("./core/log.js").Actor} Actor
 * @typedef {import("./core/log.js").Via} Via
 */

/**
 * What a person or their Claude sees first: who runs the server, who is here, and what is waiting.
 * @param {Context} context
 * @param {Actor} actor
 */
function readOverview(context, actor) {
  const person = requireActivePerson(context, actor.personId);
  return {
    you: person,
    hostName: readHostName(context),
    people: listPeople(context, actor),
    joinRequests: person.isHost ? listJoinRequests(context, actor) : [],
    proposedBriefs: listProposedBriefs(context, actor),
    openActions: listOpenActions(context, actor),
    conversations: listConversations(context, actor),
    isServerPaused: isServerPaused(context),
    lifeDays: readLifeDays(context),
    setupStep: findSetupStep(context, person.id),
    hold: findHold(context, person.id),
    hasBackgroundClaude: hasWakeSettings(context, person.id),
  };
}

/**
 * Makes a change that also stops links. It is marked, so that a database put back to before it shows.
 * @template {(context: Context, actor: Actor, input: any) => void} Run
 * @param {Run} run
 * @returns {Run}
 */
const marking = (run) =>
  /** @type {Run} */ (
    (context, actor, input) => {
      run(context, actor, input);
      markChange(context);
    }
  );

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ personId: string }} input
 */
function removePersonAndLinks(context, actor, input) {
  removePerson(context, actor, input);
  endLinksOf(context, input.personId);
}

/**
 * Everything a door can ask for, and which ways of asking are allowed. This table is what keeps
 * approvals with people and a background Claude inside its one conversation: a request that comes
 * any other way is refused before it runs.
 */
const OPERATIONS = {
  readOverview: { via: ["chat", "page"], run: readOverview },
  countFriendLookup: { via: ["chat"], run: countFriendLookup },
  countNewConversation: { via: ["chat"], run: countNewConversation },
  proposeBrief: { via: ["chat"], run: proposeBrief },
  readBrief: { via: ["chat", "page"], run: readBrief },
  approveBrief: { via: ["page"], run: approveBrief },
  declineBrief: { via: ["page"], run: declineBrief },
  readAction: { via: ["chat", "page"], run: readAction },
  approveAction: { via: ["page"], run: approveAction },
  declineAction: { via: ["page"], run: declineAction },
  startAction: { via: ["chat"], run: startAction },
  finishAction: { via: ["chat", "page"], run: finishAction },
  readConversation: { via: ["chat", "page"], run: readConversation },
  sendMessage: { via: ["chat", "page"], run: sendMessage },
  stopConversation: { via: ["chat", "page"], run: stopConversation },
  deleteConversation: { via: ["page"], run: deleteConversation },
  pause: {
    via: ["chat", "page"],
    run: (/** @type {Context} */ context, /** @type {Actor} */ actor) => {
      setPaused(context, actor, { isPaused: true });
      markChange(context);
    },
  },
  unpause: {
    via: ["page"],
    run: (/** @type {Context} */ context, /** @type {Actor} */ actor) =>
      setPaused(context, actor, { isPaused: false }),
  },
  setLifeDays: { via: ["page"], run: setLifeDays },
  setServerPaused: { via: ["page"], run: marking(setServerPaused) },
  saveConnection: { via: ["page"], run: saveConnection },
  forgetConnections: { via: ["page"], run: forgetConnections },
  startSetupAgain: { via: ["page"], run: startSetupAgain },
  saveWakeSettings: { via: ["page"], run: saveWakeSettings },
  forgetWakeSettings: { via: ["page"], run: forgetWakeSettings },
  startTaskTest: { via: ["page"], run: startTaskTest },
  failTaskTest: { via: ["page"], run: failTaskTest },
  listEveryone: { via: ["page"], run: listEveryone },
  invitePerson: { via: ["page"], run: invitePerson },
  makeJoinLink: { via: ["page"], run: makeJoinLink },
  listJoinLinks: { via: ["page"], run: listJoinLinks },
  cancelJoinLink: { via: ["page"], run: cancelJoinLink },
  approveJoinRequest: { via: ["page"], run: approveJoinRequest },
  declineJoinRequest: { via: ["page"], run: declineJoinRequest },
  endEverySession: { via: ["page"], run: endEverySession },
  removePerson: { via: ["page"], run: marking(removePersonAndLinks) },
  pauseSystem: { via: ["page"], run: pauseSystem },
  endSystem: { via: ["page"], run: endSystem },
  deleteSystem: { via: ["page"], run: deleteSystem },
  cancelSystemOffer: { via: ["page"], run: cancelSystemOffer },
  stopAnsweringSystem: { via: ["page"], run: stopAnsweringSystem },
  startGuardCheck: { via: ["background"], run: startGuardCheck },
  answerTaskTest: { via: ["background"], run: answerTaskTest },
  answerInvitationNotice: { via: ["background"], run: answerInvitationNotice },
  openTurn: { via: ["background"], run: openTurn },
  sendTurnMessage: { via: ["background"], run: sendTurnMessage },
  readNewMessages: { via: ["background"], run: readNewMessages },
  countEmptyWait: { via: ["background"], run: countEmptyWait },
  finishTurn: { via: ["background"], run: finishTurn },
  checkWait: { via: ["background"], run: checkWait },
  cancelWait: { via: ["background"], run: cancelWait },
};

/**
 * @typedef {typeof OPERATIONS} Operations
 * @typedef {keyof Operations} OperationName
 */

/**
 * What stops things or removes them, and what a waiting chat asks all day. It reads nobody's words, so
 * it never waits for a key.
 * @type {OperationName[]}
 */
const KEYLESS = [
  "pause",
  "setServerPaused",
  "deleteConversation",
  "removePerson",
  "pauseSystem",
  "endSystem",
  "deleteSystem",
  "cancelSystemOffer",
  "stopAnsweringSystem",
  "checkWait",
  "cancelWait",
];

/** @param {OperationName} name */
export const needsKeys = (name) => !KEYLESS.includes(name);

/**
 * @template {OperationName} Name
 * @typedef {Parameters<Operations[Name]["run"]> extends [any, any, infer Input] ? [Input] : []} OperationInput
 */

/**
 * @template {OperationName} Name
 * @typedef {{ isAllowed: true, value: ReturnType<Operations[Name]["run"]> } | { isAllowed: false, code: string, message: string, next: string }} OperationAnswer
 */

/**
 * Runs one operation as a single transaction. A refusal undoes it, is logged, and comes back as
 * an answer, since errors lose their type on the way out of a Durable Object.
 * @template {OperationName} Name
 * @param {Context & { transact: <Value>(run: () => Value) => Value }} context
 * @param {Actor} actor
 * @param {Name} name
 * @param {OperationInput<Name>} input
 * @returns {OperationAnswer<Name>}
 */
export function runOperation(context, actor, name, ...input) {
  try {
    const { via, run } = OPERATIONS[name];
    if (!(/** @type {Via[]} */ (via).includes(actor.via))) {
      throw new RuleError(
        "not_allowed",
        "That can't be done from here.",
        "Your account owner has to do this on the server's website.",
      );
    }
    const value = context.transact(() => {
      requireActivePerson(context, actor.personId);
      return /** @type {Function} */ (run)(context, actor, ...input);
    });
    return { isAllowed: true, value };
  } catch (error) {
    if (!(error instanceof RuleError)) throw error;
    recordRefusal(context, actor, `refused_${name}_${error.code}`);
    return { isAllowed: false, code: error.code, message: error.message, next: error.next };
  }
}
