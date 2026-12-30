import { randomUUID } from "node:crypto";
import { LIMITS } from "../core/limits.js";
import { recordRefusal } from "../core/log.js";
import { isServerPaused, requireActivePerson, requireHost } from "../core/people.js";
import { RuleError } from "../core/rule-error.js";
import { logProblem } from "../problem-log.js";
import { clearInstructions, readInstructions, saveInstructions } from "./instructions.js";
import {
  letSystemBeAnswered,
  listSystems,
  readSystem,
  requireOwnLink,
  resumeSystem,
} from "./link-control.js";
import {
  acceptOffer,
  confirmOffer,
  findOffer,
  makeOffer,
  openOffer,
  rejectOffer,
} from "./link-offers.js";
import { describeAnswering } from "./link-answering.js";
import { readLinkReport } from "./link-reports.js";
import { readThread } from "./link-thread.js";
import { findOpenLink } from "./links.js";
import { writeLinkMessage } from "./write-link-message.js";
import { pauseAfterRestore, restrictLinks, widenLinks } from "./link-restores.js";

/**
 * What the website asks about linked systems that also needs something outside the database: a link's
 * own key, or the mark that shows whether the database was put back. What only stops a link is in
 * `operations.js`, so it works whatever is broken.
 * @typedef {import("../core/log.js").Actor} Actor
 * @typedef {import("./link-upkeep.js").LinkContext} LinkContext
 * @typedef {() => LinkContext} OpenContext Gives the time as it is then, since every wait takes some.
 * @typedef {{ namespace: import("./link-upkeep.js").KeyNamespace, keys: import("./link-upkeep.js").Keys, instructionKeys: import("./link-upkeep.js").Keys, openOwnKey: () => Promise<import("./signed-json.js").SigningKey> }} Outside
 * @typedef {{ code: string, message: string, next: string }} Refusal
 */

/**
 * Asks something of KV, and refuses the whole step when it doesn't answer.
 * @template Value
 * @param {() => Promise<Value>} ask
 */
async function askOutside(ask) {
  try {
    return await ask();
  } catch (error) {
    if (error instanceof RuleError) throw error;
    logProblem("Reading or saving what a link needs failed", error);
    throw new RuleError(
      "unavailable",
      "The server can't do that right now. Nothing has changed.",
      "Try again in a few minutes.",
    );
  }
}

/**
 * Makes a key for a new link. It's written down first, so that a failure halfway leaves none behind.
 * @param {OpenContext} openContext
 * @param {Outside} outside
 */
async function prepareLink(openContext, { keys }) {
  const linkId = randomUUID();
  const { sql, now } = openContext();
  const deleteAt = now + LIMITS.keyRetryMs;
  sql.exec("INSERT INTO link_unused_keys (link_id, delete_at) VALUES (?, ?)", linkId, deleteAt);
  await askOutside(() => keys.create(linkId));
  return linkId;
}

/**
 * A link whose key can't be opened, such as after a new `SERVER_SECRET`, can never take a message.
 * @param {OpenContext} openContext
 * @param {Outside} outside
 * @param {string} linkId
 */
async function requireReadableLink(openContext, { keys }, linkId) {
  await askOutside(() => keys.load([linkId], openContext().now));
  if (keys.find(linkId) !== null) return;
  throw new RuleError(
    "link_unreadable",
    "The server can't open this link's messages any more.",
    "Try again in a few minutes. If it stays this way, end the link, delete it, and link the system again.",
  );
}

/**
 * @param {OpenContext} openContext
 * @param {Outside} outside
 * @param {Actor} actor
 * @param {Omit<Parameters<typeof makeOffer>[2], "newLinkId">} input
 */
async function offerLink(openContext, outside, actor, input) {
  let newLinkId = "";
  if (input.linkId === undefined) newLinkId = await prepareLink(openContext, outside);
  else await requireReadableLink(openContext, outside, input.linkId);
  const context = openContext();
  return context.transact(() => {
    const made = makeOffer(context, actor, { ...input, newLinkId });
    context.sql.exec("DELETE FROM link_unused_keys WHERE link_id = ?", newLinkId);
    return made;
  });
}

/**
 * Makes a change that lets more through.
 * @param {OpenContext} openContext
 * @param {Outside} outside
 * @param {(context: LinkContext) => void} change
 */
const widen = (openContext, { namespace }, change) =>
  askOutside(() => widenLinks(openContext(), namespace, () => change(openContext())));

/**
 * What keeps the host from writing on a link: a switch, or something about the link itself. Each is
 * put right on another page.
 * @typedef {"server_switch" | "own_switch" | "link"} WritingStop
 * @param {LinkContext} context
 * @param {Actor} actor
 * @param {string} linkId
 * @returns {WritingStop | null}
 */
function findWritingStop(context, { personId }, linkId) {
  if (isServerPaused(context)) return "server_switch";
  if (requireActivePerson(context, personId).isPaused) return "own_switch";
  const open = findOpenLink(context, linkId);
  return open === null || open.isPaused ? "link" : null;
}

/**
 * @param {OpenContext} openContext
 * @param {Outside} outside
 * @param {Actor} actor
 * @param {{ linkId: string, pagesBack: number }} input
 */
async function readSystemThread(
  openContext,
  { namespace, keys, instructionKeys },
  actor,
  { linkId, pagesBack },
) {
  requireOwnLink(openContext(), actor, linkId);
  const { isReadable } = await askOutside(async () => {
    await pauseAfterRestore(openContext(), namespace);
    await keys.load([linkId], openContext().now);
    return readInstructions(openContext(), instructionKeys, actor.personId);
  });
  const context = openContext();
  const { name } = requireOwnLink(context, actor, linkId);
  return {
    id: linkId,
    name: /** @type {string} */ (name),
    writingStop: findWritingStop(context, actor, linkId),
    answering: describeAnswering(
      context,
      { linkId, ownerId: actor.personId },
      { areInstructionsReadable: isReadable },
    ),
    report: readLinkReport(context, linkId),
    ...readThread(context, linkId, pagesBack),
  };
}

/**
 * Sends what the host typed on the website. Only these words go out as a person's.
 * @param {OpenContext} openContext
 * @param {Outside} outside
 * @param {Actor} actor
 * @param {{ linkId: string, text: string, kind: string }} input
 */
async function writeToSystem(openContext, outside, actor, { linkId, text, kind }) {
  const starting = openContext();
  requireOwnLink(starting, actor, linkId);
  const { name, signInId } = requireActivePerson(starting, actor.personId);
  await askOutside(async () => {
    await pauseAfterRestore(starting, outside.namespace);
    await outside.keys.load([linkId], openContext().now);
  });
  const stop = findWritingStop(openContext(), actor, linkId);
  if (stop === "server_switch") {
    throw new RuleError(
      "server_switch",
      "The server is switched off. Nothing was sent.",
      "Turn sending back on under People, then write again.",
    );
  }
  if (stop === "own_switch") {
    throw new RuleError(
      "own_switch",
      "Your off switch is on. Nothing was sent.",
      "Turn it off under Conversations, then write again.",
    );
  }
  const signingKey = await outside.openOwnKey();
  const written = await writeLinkMessage(
    openContext,
    { keys: outside.keys, signingKey },
    {
      linkId,
      text,
      kind: kind === "ask" ? "ask" : "say",
      author: { type: "person", github_id: Number(signInId.replace(/^github:/, "")), name },
      via: "page",
    },
  );
  if (!written.isAllowed) throw new RuleError(written.code, written.message, written.next);
}

/**
 * What the host can ask for, and only on the website.
 */
const HOST_STEPS = {
  readInstructions: (
    /** @type {OpenContext} */ openContext,
    /** @type {Outside} */ { instructionKeys },
    /** @type {Actor} */ { personId },
  ) => askOutside(() => readInstructions(openContext(), instructionKeys, personId)),
  saveInstructions: (
    /** @type {OpenContext} */ openContext,
    /** @type {Outside} */ { instructionKeys },
    /** @type {Actor} */ actor,
    /** @type {{ text: string }} */ { text },
  ) => askOutside(() => saveInstructions(openContext, instructionKeys, actor, text)),
  clearInstructions: async (
    /** @type {OpenContext} */ openContext,
    /** @type {Outside} */ _outside,
    /** @type {Actor} */ actor,
  ) => clearInstructions(openContext(), actor),
  offerLink,
  readSystemThread,
  writeToSystem,
  listSystems: async (
    /** @type {OpenContext} */ openContext,
    /** @type {Outside} */ { namespace },
    /** @type {Actor} */ actor,
  ) => {
    // A link from a database that was put back must never look as if it works.
    await askOutside(() => pauseAfterRestore(openContext(), namespace));
    return listSystems(openContext(), actor);
  },
  readSystem: async (
    /** @type {OpenContext} */ openContext,
    /** @type {Outside} */ { namespace },
    /** @type {Actor} */ actor,
    /** @type {Parameters<typeof readSystem>[2]} */ input,
  ) => {
    await askOutside(() => pauseAfterRestore(openContext(), namespace));
    return readSystem(openContext(), actor, input);
  },
  acceptOffer: (
    /** @type {OpenContext} */ openContext,
    /** @type {Outside} */ outside,
    /** @type {Actor} */ actor,
    /** @type {Parameters<typeof acceptOffer>[2]} */ input,
  ) => widen(openContext, outside, (context) => acceptOffer(context, actor, input)),
  letSystemBeAnswered: (
    /** @type {OpenContext} */ openContext,
    /** @type {Outside} */ outside,
    /** @type {Actor} */ actor,
    /** @type {{ linkId: string }} */ input,
  ) => widen(openContext, outside, (context) => letSystemBeAnswered(context, actor, input)),
  resumeSystem: (
    /** @type {OpenContext} */ openContext,
    /** @type {Outside} */ outside,
    /** @type {Actor} */ actor,
    /** @type {Parameters<typeof resumeSystem>[2]} */ input,
  ) => widen(openContext, outside, (context) => resumeSystem(context, actor, input)),
};

/**
 * What the owner of the other system can ask for. They have no account here: they hold the token that
 * the host sent, and GitHub said who they are.
 */
const OTHER_OWNER_STEPS = {
  hasOffer: (/** @type {LinkContext} */ context, /** @type {{ token: string }} */ { token }) =>
    findOffer(context, token) !== null,
  openOffer: (
    /** @type {LinkContext} */ context,
    /** @type {{ token: string, signInId: string }} */ { token, signInId },
  ) => openOffer(context, token, signInId),
  confirmOffer: (
    /** @type {LinkContext} */ context,
    /** @type {Parameters<typeof confirmOffer>[1]} */ input,
  ) => context.transact(() => confirmOffer(context, input)),
  rejectOffer: (
    /** @type {LinkContext} */ context,
    /** @type {Parameters<typeof rejectOffer>[1]} */ input,
  ) => restrictLinks(context, () => rejectOffer(context, input)),
};

/**
 * @typedef {typeof HOST_STEPS} HostSteps
 * @typedef {typeof OTHER_OWNER_STEPS} OtherOwnerSteps
 */

/**
 * Runs a step, and gives a refusal as an answer, since errors lose their type on the way out of a
 * Durable Object.
 * @template Value
 * @param {() => Value | Promise<Value>} run
 * @returns {Promise<{ isAllowed: true, value: Value } | ({ isAllowed: false } & Refusal)>}
 */
export async function answerStep(run) {
  try {
    return { isAllowed: true, value: await run() };
  } catch (error) {
    if (!(error instanceof RuleError)) throw error;
    return { isAllowed: false, code: error.code, message: error.message, next: error.next };
  }
}

/**
 * @template {keyof HostSteps} Name
 * @param {OpenContext} openContext
 * @param {Outside} outside
 * @param {Actor} actor
 * @param {Name} name
 * @param {any} [input]
 */
export async function runHostStep(openContext, outside, actor, name, input) {
  const answer = await answerStep(() => {
    if (actor.via !== "page") {
      throw new RuleError(
        "not_allowed",
        "That can't be done from here.",
        "Your account owner has to do this on the server's website.",
      );
    }
    // Before anything outside is asked or marked.
    requireHost(openContext(), actor);
    return /** @type {Function} */ (HOST_STEPS[name])(openContext, outside, actor, input);
  });
  if (!answer.isAllowed) recordRefusal(openContext(), actor, `refused_${name}_${answer.code}`);
  return answer;
}

/**
 * Nothing is logged about a refusal, since anyone can ask.
 * @template {keyof OtherOwnerSteps} Name
 * @param {OpenContext} openContext
 * @param {Name} name
 * @param {any} input
 */
export const runOtherOwnerStep = (openContext, name, input) =>
  answerStep(() => /** @type {Function} */ (OTHER_OWNER_STEPS[name])(openContext(), input));
