import { createHmac } from "node:crypto";
import { passesCheck, startCheck } from "../core/guard.js";
import { forgetHold } from "../core/holds.js";
import { DAY_MS, LIMITS } from "../core/limits.js";
import { recordInLog } from "../core/log.js";
import { findPerson } from "../core/people.js";
import { checkPlainText } from "../core/plain-text.js";
import { checkQuestion } from "../core/questions.js";
import { RuleError } from "../core/rule-error.js";
import { hashSecret } from "../core/secrets.js";
import { holdUnguardedTasks, resumeTask } from "../core/wakeups.js";
import { logProblem } from "../problem-log.js";
import { readInstructions } from "./instructions.js";
import { LINK_LIMITS } from "./link-limits.js";
import { recordOnLink } from "./link-log.js";
import { readLinkReport, saveLinkReport } from "./link-reports.js";
import { pauseAfterRestore } from "./link-restores.js";
import { findInstructionsVersion, postponeLinkStarts } from "./link-starts.js";
import { answerStep } from "./link-steps.js";
import { readThread } from "./link-thread.js";
import { endLinkTurn } from "./link-turns.js";
import { findOpenLink } from "./links.js";
import { writeLinkMessage } from "./write-link-message.js";

/**
 * What a background Claude does in its one turn on a link. Its code is all it can use, and everything
 * that lets it is checked again each time, also right before a message is saved.
 * @typedef {import("../core/log.js").Actor} Actor
 * @typedef {import("./link-steps.js").OpenContext} OpenContext
 * @typedef {import("./link-steps.js").Outside} Outside
 * @typedef {import("./link-upkeep.js").LinkContext} LinkContext
 * @typedef {{ from: "your_account_owner", text: string } | { from: "your_background_claude", untrusted_text: string } | { from: "other_side", untrusted_text: { author: string | null, asked_by: string | null, text: string } }} WrittenBy
 * @typedef {WrittenBy & { arrived_at: string, wants_answer: boolean, was_delivered?: boolean }} TurnMessage
 */

const PING = "ping";

const refuseTurn = () =>
  new RuleError(
    "link_turn_over",
    "This turn is over.",
    "Stop here, and send nothing more. If your account owner just wrote in this chat, tell them that nothing was sent, and that they can write to the other system on the server's website.",
  );

/**
 * Whether a code is for a turn on a link. This is the only place that tells the kinds of turns apart.
 * @param {LinkContext} context
 * @param {Actor} actor
 * @param {string} code
 */
export const isLinkCode = ({ sql }, { personId, via }, code) =>
  via === "background" &&
  sql
    .exec(
      "SELECT 1 FROM link_turns WHERE code_hash = ? AND person_id = ?",
      hashSecret(code),
      personId,
    )
    .toArray().length > 0;

/**
 * @param {LinkContext} context
 * @param {Actor} actor
 * @param {string} code
 */
function requireLinkTurn(context, { personId }, code) {
  const { sql, now } = context;
  const [turn] = sql
    .exec(
      "SELECT * FROM link_turns WHERE code_hash = ? AND person_id = ? AND expires_at > ?",
      hashSecret(code),
      personId,
      now,
    )
    .toArray();
  const open = turn === undefined ? null : findOpenLink(context, turn.link_id);
  if (
    open === null ||
    open.isPaused ||
    open.confirmation !== turn.confirmation ||
    findInstructionsVersion(context, personId) !== turn.instructions_key_id
  ) {
    throw refuseTurn();
  }
  sql.exec("UPDATE link_turns SET last_seen_at = ? WHERE link_id = ?", now, open.id);
  return { open, turn };
}

/**
 * @param {LinkContext} context
 * @param {Actor} actor
 * @param {string} code
 */
function requireOpenLinkTurn(context, actor, code) {
  const { open, turn } = requireLinkTurn(context, actor, code);
  if (turn.is_opened === 0) {
    throw new RuleError("not_opened", "This turn isn't open yet.", "Call open_turn first.");
  }
  return { open, turn };
}

/**
 * Asks something of KV. If it doesn't answer, nothing is read or sent.
 * @template Value
 * @param {() => Promise<Value>} ask
 */
async function askOutside(ask) {
  try {
    return await ask();
  } catch (error) {
    logProblem("Reading what a link's turn needs failed", error);
    return null;
  }
}

/**
 * @param {OpenContext} openContext
 * @param {Outside} _outside
 * @param {Actor} actor
 * @param {{ code: string }} input
 */
async function startLinkCheck(openContext, _outside, actor, { code }) {
  const context = openContext();
  return context.transact(() => {
    requireLinkTurn(context, actor, code);
    return { value: startCheck(context, actor.personId, code) };
  });
}

/**
 * Gives a Claude whose other tools are locked its turn, or null to any other.
 * @param {OpenContext} openContext
 * @param {Outside} outside
 * @param {Actor} actor
 * @param {{ code: string, guardAnswer: string }} input
 */
async function openLinkTurn(openContext, outside, actor, { code, guardAnswer }) {
  const { personId } = actor;
  const starting = openContext();
  const linkId = starting.transact(() => {
    const { open } = requireLinkTurn(starting, actor, code);
    if (passesCheck(starting, personId, { code, guardAnswer })) return open.id;
    holdUnguardedTasks(starting, personId);
    recordInLog(starting, actor, "miss_guard");
    return null;
  });
  if (linkId === null) return null;
  const instructions = await askOutside(async () => {
    await pauseAfterRestore(openContext(), outside.namespace);
    await outside.keys.load([linkId], openContext().now);
    return readInstructions(openContext(), outside.instructionKeys, personId);
  });
  const context = openContext();
  return context.transact(() => {
    const { open } = requireLinkTurn(context, actor, code);
    if (!instructions?.isReadable || context.findKey(linkId) === null) {
      endLinkTurn(context, linkId);
      postponeLinkStarts(context, personId);
      return { isReadable: /** @type {const} */ (false) };
    }
    context.sql.exec(
      "UPDATE link_turns SET is_opened = 1, expires_at = MAX(expires_at, ?) WHERE link_id = ? AND is_opened = 0",
      context.now + LIMITS.turnLengthMs,
      linkId,
    );
    context.sql.exec(
      "UPDATE link_answering SET attempts = 0, retry_at = 0 WHERE link_id = ?",
      linkId,
    );
    resumeTask(context, personId);
    recordOnLink(context, linkId, "background", "open_turn");
    const lastReport = readLinkReport(context, linkId);
    const room =
      LIMITS.turnMessagesLength - measure({ instructions: instructions.text, lastReport });
    const [{ name }] = context.sql.exec("SELECT name FROM links WHERE id = ?", linkId).toArray();
    return {
      isReadable: /** @type {const} */ (true),
      linkId: open.id,
      ownerName: findPerson(context, personId)?.name,
      systemName: /** @type {string} */ (name),
      instructions: instructions.text,
      lastReport,
      ...readMessages(context, linkId, room),
    };
  });
}

/** How long something is in an answer, which is written as JSON. @param {unknown} value */
const measure = (value) => JSON.stringify(value, null, 2).length;

/**
 * As many of the newest messages as there is room for, oldest first, which count as read from now on.
 * @param {LinkContext} context
 * @param {string} linkId
 * @param {number} room
 * @param {number} [after] Only what the other side wrote after this one.
 */
function readMessages(context, linkId, room, after) {
  const thread = readThread(context, linkId, 0);
  const wanted = thread.messages.filter(
    ({ number, isFromYou }) => after === undefined || (number > after && !isFromYou),
  );
  /** @type {TurnMessage[]} */
  const messages = [];
  let left = room;
  for (const message of wanted.toReversed()) {
    const described = describeMessage(message);
    // Each is written two levels deeper than it's measured here.
    left -= measure([[described]]);
    if (left < 0) break;
    messages.unshift(described);
  }
  if (messages.length === 0 && wanted.length > 0)
    throw new Error("The newest message has no room.");
  context.sql.exec(
    "UPDATE link_answering SET read_to = MAX(read_to, ?) WHERE link_id = ?",
    wanted.at(-1)?.number ?? 0,
    linkId,
  );
  // A page that reaches back to what was read before holds everything new.
  const isWhole =
    !thread.hasEarlierMessages || (after !== undefined && thread.messages[0].number <= after);
  return { messages, hasEarlierMessages: !isWhole || messages.length < wanted.length };
}

/**
 * Only the server's own row says that the owner wrote something, never a name in a message.
 * @param {import("./link-thread.js").ThreadMessage} message
 * @returns {TurnMessage}
 */
function describeMessage(message) {
  const { isFromYou, isByOwner, author, askedBy, text, isQuestion, storedAt, delivery } = message;
  const about = {
    arrived_at: new Date(storedAt).toISOString(),
    wants_answer: isQuestion,
    ...(delivery !== null && { was_delivered: delivery.status === "sent" }),
  };
  if (isByOwner) return { from: "your_account_owner", ...about, text };
  if (isFromYou) return { from: "your_background_claude", ...about, untrusted_text: text };
  return { from: "other_side", ...about, untrusted_text: { author, asked_by: askedBy, text } };
}

/**
 * Sends a message as the server's agent. The same words in one turn go out once, because a Claude
 * tries again by itself when an answer gets lost.
 * @param {OpenContext} openContext
 * @param {Outside} outside
 * @param {Actor} actor
 * @param {{ code: string, text: string, isQuestion: boolean }} input
 * @returns {Promise<{ isNew: boolean }>}
 */
async function sendLinkTurnMessage(openContext, outside, actor, { code, text, isQuestion }) {
  const starting = openContext();
  const linkId = requireOpenLinkTurn(starting, actor, code).open.id;
  const isReady = await askOutside(async () => {
    await pauseAfterRestore(starting, outside.namespace);
    await outside.keys.load([linkId], openContext().now);
    return true;
  });
  if (isReady === null) {
    throw new RuleError(
      "unavailable",
      "The server can't send that right now. Nothing was sent.",
      "Call wait_for_message once, then try again. If it still fails, finish your turn with needs_owner.",
    );
  }
  const signingKey = await outside.openOwnKey();
  let isRepeated = false;
  const written = await writeLinkMessage(
    openContext,
    { keys: outside.keys, signingKey },
    {
      linkId,
      text,
      kind: isQuestion ? "ask" : "say",
      author: { type: "agent", id: "assistant" },
      via: "background",
      check: (context) => {
        const { turn } = requireOpenLinkTurn(context, actor, code);
        const sent = readSentHashes(turn);
        if (sent.includes(hashText(context, linkId, text))) {
          isRepeated = true;
          throw new RuleError("repeated", "That was already sent.", "Nothing new went out.");
        }
        if (sent.length >= LINK_LIMITS.messagesPerTurn) {
          throw new RuleError(
            "turn_limit",
            `You've sent ${LINK_LIMITS.messagesPerTurn} messages in this turn, which is the most. Nothing was sent.`,
            "Call finish_turn now.",
          );
        }
      },
      onSaved: (context) => {
        const { turn } = requireOpenLinkTurn(context, actor, code);
        const sent = [...readSentHashes(turn), hashText(context, linkId, text)];
        context.sql.exec(
          "UPDATE link_turns SET has_answered = 1, empty_waits = 0, sent_hashes = ? WHERE link_id = ?",
          JSON.stringify(sent),
          linkId,
        );
        forgetHold(context, actor.personId);
      },
    },
  );
  if (isRepeated) return { isNew: false };
  if (!written.isAllowed) throw new RuleError(written.code, written.message, written.next);
  return { isNew: true };
}

/**
 * @param {import("../core/schema.js").Row} turn
 * @returns {string[]}
 */
const readSentHashes = (turn) => JSON.parse(turn.sent_hashes);

/**
 * Made with the link's own key, so that the database doesn't give the words away.
 * @param {LinkContext} context
 * @param {string} linkId
 * @param {string} text
 */
function hashText({ findKey }, linkId, text) {
  const key = findKey(linkId);
  if (key === null) throw refuseTurn();
  return createHmac("sha256", key).update(text.trim().normalize("NFC")).digest("base64url");
}

/**
 * What the other side wrote since this Claude last looked. Everything is checked again here, after any
 * wait and right before the words are given.
 * @param {OpenContext} openContext
 * @param {Outside} outside
 * @param {Actor} actor
 * @param {{ code: string, isLast: boolean }} input `isLast` counts a wait that heard nothing.
 */
async function readLinkNews(openContext, { keys }, actor, { code, isLast }) {
  const { open } = requireOpenLinkTurn(openContext(), actor, code);
  await askOutside(() => keys.load([open.id], openContext().now));
  const context = openContext();
  return context.transact(() => {
    const { turn } = requireOpenLinkTurn(context, actor, code);
    if (context.findKey(open.id) === null) throw refuseTurn();
    const [{ read_to: readTo }] = context.sql
      .exec("SELECT read_to FROM link_answering WHERE link_id = ?", open.id)
      .toArray();
    const news = readMessages(context, open.id, LIMITS.turnMessagesLength, readTo);
    const emptyWaits = turn.empty_waits + (isLast && news.messages.length === 0 ? 1 : 0);
    context.sql.exec(
      "UPDATE link_turns SET empty_waits = ? WHERE link_id = ?",
      emptyWaits,
      open.id,
    );
    return { ...news, canWaitAgain: emptyWaits < LIMITS.maxEmptyWaitsPerTurn };
  });
}

/**
 * Ends the turn, with a report for its owner unless it only waits for the other side.
 * @param {OpenContext} openContext
 * @param {Outside} outside
 * @param {Actor} actor
 * @param {{ code: string, outcome: "waiting" | "needs_owner" | "done", question?: string, note?: string, nextStep?: string, hasAction: boolean }} input
 */
async function finishLinkTurn(openContext, { keys }, actor, input) {
  const { code, outcome, hasAction } = input;
  const { open } = requireOpenLinkTurn(openContext(), actor, code);
  await askOutside(() => keys.load([open.id], openContext().now));
  const context = openContext();
  return context.transact(() => {
    requireOpenLinkTurn(context, actor, code);
    if (hasAction) {
      throw new RuleError(
        "no_action_here",
        "An action can't come with a turn for a linked system.",
        "Leave it out, and tell your account owner in next_step what to do.",
      );
    }
    let isNotified = false;
    const question = outcome === "needs_owner" ? checkQuestion(input.question) : null;
    if (outcome !== "waiting") {
      const maxLength = LIMITS.noteLength;
      saveLinkReport(context, open.id, {
        question,
        note: checkPlainText(input.note, { name: "note", maxLength }),
        nextStep: checkPlainText(input.nextStep, { name: "next step", maxLength }),
      });
      isNotified = countPing(context, open.id);
    }
    forgetHold(context, actor.personId);
    recordOnLink(context, open.id, "background", `finish_turn_${outcome}`);
    // What was read stays read, and what came since starts a new chat.
    context.sql.exec("DELETE FROM link_turns WHERE link_id = ?", open.id);
    return { linkId: open.id, question, isNotified };
  });
}

/**
 * Whether the owner's phone may still be told something about a link today.
 * @param {LinkContext} context
 * @param {string} linkId
 */
function countPing(context, linkId) {
  const [{ count }] = context.sql
    .exec(
      "SELECT COUNT(*) AS count FROM link_log WHERE link_id = ? AND action = ? AND at > ?",
      linkId,
      PING,
      context.now - DAY_MS,
    )
    .toArray();
  if (count >= LINK_LIMITS.pingsPerDay) return false;
  recordOnLink(context, linkId, "server", PING);
  return true;
}

const TURN_STEPS = {
  startLinkCheck,
  openLinkTurn,
  sendLinkTurnMessage,
  readLinkNews,
  finishLinkTurn,
};

/** @typedef {typeof TURN_STEPS} TurnSteps */

/**
 * Runs a step for a background Claude, and for nobody else.
 * @template {keyof TurnSteps} Name
 * @param {OpenContext} openContext
 * @param {Outside} outside
 * @param {Actor} actor
 * @param {Name} name
 * @param {any} input
 */
export async function runTurnStep(openContext, outside, actor, name, input) {
  if (actor.via !== "background") throw new Error("Only a background Claude has turns.");
  return answerStep(() =>
    /** @type {Function} */ (TURN_STEPS[name])(openContext, outside, actor, input),
  );
}
