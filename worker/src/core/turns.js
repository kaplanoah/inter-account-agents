import { proposeAction } from "./agreed-actions.js";
import { findApprovedBrief } from "./brief-lookup.js";
import { requireReadable } from "./content.js";
import {
  finishSide,
  hasMessagesBefore,
  haveOthersReported,
  listMessages,
  reportForNow,
} from "./conversations.js";
import { passesCheck, startCheck } from "./guard.js";
import { countWakeup, forgetHold, requireStartAllowed } from "./holds.js";
import { isNoticeCode } from "./invitation-notices.js";
import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { requireConversation } from "./membership.js";
import { sendMessage } from "./messages.js";
import { keepNewestMessages } from "./newest-messages.js";
import { findPerson, isServerPaused } from "./people.js";
import { checkPlainText } from "./plain-text.js";
import {
  askOwner,
  checkQuestion,
  findSleepingTurn,
  listClaimedAnswers,
  saveClaimedAnswer,
} from "./questions.js";
import { claimReportNotice } from "./report-notices.js";
import { saveReport } from "./reports.js";
import { RuleError } from "./rule-error.js";
import { wasTurnRefusedSending } from "./send-limit.js";
import { hashSecret } from "./secrets.js";
import { isTestCode } from "./task-tests.js";
import { endWait, startWait } from "./waits.js";
import { holdUnguardedTask, queueWakeup, resumeTask } from "./wakeups.js";

/**
 * A turn is one wake-up of a background Claude: it opens one conversation, for one person, for a
 * short time. Its code is all that session can use, so it can reach nothing else.
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 */

/** For a Claude whose owner may have just replied to a question in its chat. */
const IF_OWNER_REPLIED =
  "If your account owner just replied here, tell them that nothing was sent, and that they can tell another chat to share the answer, or answer on the server's website.";

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} code
 */
function requireTurn(context, actor, code) {
  const { sql, now } = context;
  if (isServerPaused(context) || findPerson(context, actor.personId)?.isPaused) {
    throw new RuleError("paused", "The off switch is on.", `Stop here. ${IF_OWNER_REPLIED}`);
  }
  const [turn] = sql
    .exec(
      "SELECT * FROM turns WHERE code_hash = ? AND person_id = ? AND expires_at > ?",
      hashSecret(code),
      actor.personId,
      now,
    )
    .toArray();
  const brief =
    turn === undefined ? null : findApprovedBrief(context, turn.conversation_id, actor.personId);
  if (turn === undefined || brief === null || brief.endsAt <= now) {
    throw new RuleError("turn_over", "This turn is over.", `Stop here. ${IF_OWNER_REPLIED}`);
  }
  sql.exec("UPDATE turns SET last_seen_at = ? WHERE code_hash = ?", now, turn.code_hash);
  return {
    codeHash: /** @type {string} */ (turn.code_hash),
    conversationId: /** @type {string} */ (turn.conversation_id),
    isOpened: turn.is_opened === 1,
    // Opening a turn is what sets its end.
    openedAt: /** @type {number} */ (turn.expires_at) - LIMITS.turnLengthMs,
    emptyWaits: /** @type {number} */ (turn.empty_waits),
    brief,
  };
}

/**
 * A turn that is open. Nothing of a conversation is read or sent before its session has shown, by
 * opening the turn, that its other tools are locked.
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} code
 */
function requireOpenTurn(context, actor, code) {
  const turn = requireTurn(context, actor, code);
  if (!turn.isOpened) {
    throw new RuleError("not_opened", "This turn isn't open yet.", "Call open_turn first.");
  }
  return turn;
}

/**
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} personId
 * @param {import("./conversations.js").Message[]} messages
 */
function markReadByBackground({ sql }, conversationId, personId, messages) {
  sql.exec(
    `UPDATE participants SET background_read_to = MAX(background_read_to, ?)
     WHERE conversation_id = ? AND person_id = ?`,
    messages.at(-1)?.number ?? 0,
    conversationId,
    personId,
  );
}

/**
 * Asks a woken Claude to show that its other tools are locked, before it is told anything.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string }} input
 */
export function startGuardCheck(context, actor, { code }) {
  const isKnown =
    isTestCode(context, actor.personId, code) ||
    isNoticeCode(context, actor.personId, code) ||
    findSleepingTurn(context, actor.personId, code) !== null;
  if (!isKnown) requireTurn(context, actor, code);
  return { value: startCheck(context, actor.personId, code) };
}

/**
 * Wakes the turn that sleeps on a question, once, with the answer its Claude says it got.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string, sleeping: import("./questions.js").SleepingTurn, ownerAnswer?: string }} input
 */
function wakeSleepingTurn(context, actor, { code, sleeping, ownerAnswer }) {
  const { sql, now } = context;
  if (ownerAnswer === undefined) {
    throw new RuleError(
      "no_answer",
      "This turn is waiting for your account owner's answer.",
      "Only they can give it, by writing in this chat. If they have, call open_turn again with only the turn_code, and then with their exact words in owner_answer. If not, stop here.",
    );
  }
  requireStartAllowed(context, actor.personId, {
    whose: "Your account owner's",
    next: () => `Stop here. ${IF_OWNER_REPLIED}`,
  });
  const { conversationId, questionId, brief } = sleeping;
  const side = { conversationId, personId: actor.personId };
  const rule = { name: "owner's answer", maxLength: LIMITS.messageLength };
  saveClaimedAnswer(context, side, { questionId, answer: checkPlainText(ownerAnswer, rule) });
  countWakeup(context, actor.personId);
  sql.exec(
    `UPDATE participants SET status = 'active', note = '', next_step = ''
     WHERE conversation_id = ? AND person_id = ?`,
    conversationId,
    actor.personId,
  );
  sql.exec(
    `INSERT INTO turns (code_hash, person_id, conversation_id, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    hashSecret(code),
    actor.personId,
    conversationId,
    now,
    now + LIMITS.turnStartMs,
  );
  recordInLog(context, actor, "wake_with_answer", { conversationId, briefId: brief.id });
}

/**
 * Everything the server tells a woken Claude: one conversation and its owner's brief for it. Null if
 * its other tools aren't locked, and then its turn is over.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string, guardAnswer: string, ownerAnswer?: string }} input
 */
export function openTurn(context, actor, { code, guardAnswer, ownerAnswer }) {
  const sleeping = findSleepingTurn(context, actor.personId, code);
  const { conversationId, brief } = sleeping ?? requireTurn(context, actor, code);
  if (!passesCheck(context, actor.personId, { code, guardAnswer })) {
    holdUnguardedTask(context, actor.personId, conversationId);
    recordInLog(context, actor, "miss_guard", { conversationId, briefId: brief.id });
    return null;
  }
  if (sleeping !== null) wakeSleepingTurn(context, actor, { code, sleeping, ownerAnswer });
  const { codeHash, isOpened } = requireTurn(context, actor, code);
  requireReadable(context, conversationId);
  if (!isOpened) {
    context.sql.exec(
      "UPDATE turns SET is_opened = 1, expires_at = ? WHERE code_hash = ?",
      context.now + LIMITS.turnLengthMs,
      codeHash,
    );
    endWait(context, { conversationId, personId: actor.personId });
    // It is about to read everything, so a wake-up still on its way has nothing left to do.
    context.sql.exec(
      `UPDATE wakeups SET status = 'sent'
       WHERE status = 'waiting' AND person_id = ? AND conversation_id = ?`,
      actor.personId,
      conversationId,
    );
    // Opening isn't answering, so misses in a row still count until it sends or finishes.
    resumeTask(context, actor.personId);
    recordInLog(context, actor, "open_turn", { conversationId, briefId: brief.id });
  }
  const { status, participant } = requireConversation(context, actor, conversationId);
  const lastReport =
    participant.note === "" ? null : { note: participant.note, nextStep: participant.nextStep };
  const side = { conversationId, personId: actor.personId };
  const ownerAnswers = keepNewestMessages(
    listClaimedAnswers(context, side).filter(({ briefId }) => briefId === brief.id),
    LIMITS.turnAnswersLength,
  );
  const messages = keepNewestMessages(
    listMessages(context, conversationId, actor.personId),
    LIMITS.turnMessagesLength - JSON.stringify({ ownerAnswers, lastReport }).length,
  );
  markReadByBackground(context, conversationId, actor.personId, messages);
  return {
    ownerName: findPerson(context, actor.personId)?.name,
    brief,
    status,
    haveOthersReported: haveOthersReported(context, side),
    lastReport,
    ownerAnswers,
    messages,
    hasEarlierMessages: hasMessagesBefore(context, conversationId, messages),
  };
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string, text: string }} input
 */
export function sendTurnMessage(context, actor, { code, text }) {
  const { codeHash, conversationId } = requireOpenTurn(context, actor, code);
  context.sql.exec("UPDATE turns SET empty_waits = 0 WHERE code_hash = ?", codeHash);
  forgetHold(context, actor.personId);
  return sendMessage(context, actor, { conversationId, text });
}

/**
 * New messages from the others since this Claude last looked.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string }} input
 */
export function readNewMessages(context, actor, { code }) {
  const { conversationId } = requireOpenTurn(context, actor, code);
  requireReadable(context, conversationId);
  const { status, participant } = requireConversation(context, actor, conversationId);
  const unread = listMessages(context, conversationId, actor.personId, {
    after: participant.backgroundReadTo,
  }).filter((message) => !message.isFromYou);
  const messages = keepNewestMessages(unread, LIMITS.turnMessagesLength);
  markReadByBackground(context, conversationId, actor.personId, messages);
  return {
    status,
    haveOthersReported: haveOthersReported(context, { conversationId, personId: actor.personId }),
    messages,
    hasEarlierMessages: messages.length < unread.length,
    conversationId,
  };
}

/**
 * Counts a wait that heard nothing. After a few, the session should end and be woken later.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string }} input
 */
export function countEmptyWait(context, actor, { code }) {
  const { codeHash, conversationId, openedAt, emptyWaits } = requireOpenTurn(context, actor, code);
  const count = emptyWaits + 1;
  context.sql.exec("UPDATE turns SET empty_waits = ? WHERE code_hash = ?", count, codeHash);
  const canWaitAgain = count < LIMITS.maxEmptyWaitsPerTurn;
  if (!canWaitAgain) {
    endTurn(context, codeHash);
    restartRefusedTurn(context, { conversationId, personId: actor.personId }, openedAt);
  }
  return { canWaitAgain };
}

/**
 * Ends a turn, and lets a message that came in during it wake a new session at once.
 * @param {Context} context
 * @param {string} codeHash
 */
function endTurn({ sql, now }, codeHash) {
  const [turn] = sql
    .exec("DELETE FROM turns WHERE code_hash = ? RETURNING person_id, conversation_id", codeHash)
    .toArray();
  if (turn === undefined) return;
  sql.exec(
    `UPDATE wakeups SET due_at = ? WHERE status = 'waiting' AND person_id = ? AND conversation_id = ?`,
    now,
    turn.person_id,
    turn.conversation_id,
  );
}

/**
 * Queues a new start for a Claude that was refused a message at the sending limit, for when it can
 * send. No answer is coming to start it, because the other person never got that message.
 * @param {Context} context
 * @param {{ conversationId: string, personId: string }} side
 * @param {number} openedAt
 */
function restartRefusedTurn(context, { conversationId, personId }, openedAt) {
  if (!wasTurnRefusedSending(context, personId, openedAt)) return;
  queueWakeup(context, personId, conversationId, { isForMessagesOnly: false });
}

/**
 * How a background Claude ends its session: waiting for the other person, asking its owner, or
 * telling its owner how it went. Only people end a conversation, so it stays open after that. Gives
 * the question as it was checked, the wait of a chat that can stay open, if there is one, and whether
 * the owner's phone should hear of a report.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string, outcome: "waiting" | "needs_owner" | "done", question?: string, note?: string, nextStep?: string, action?: import("./agreed-actions.js").ActionDraft, canWait?: boolean }} input
 */
export function finishTurn(context, actor, input) {
  const { code, outcome, question, note, nextStep, action, canWait = false } = input;
  const { codeHash, conversationId, openedAt, brief } = requireOpenTurn(context, actor, code);
  const rule = { maxLength: LIMITS.noteLength, isOptional: outcome === "waiting" };
  const report = {
    note: checkPlainText(note, { name: "note", ...rule }),
    nextStep: checkPlainText(nextStep, { name: "next step", ...rule }),
  };
  if (action !== undefined && outcome !== "done") {
    throw new RuleError(
      "bad_action",
      "An action can only come with outcome done.",
      "Leave the action out, or finish with done if both sides have agreed.",
    );
  }
  forgetHold(context, actor.personId);
  recordInLog(context, actor, `finish_turn_${outcome}`, { conversationId, briefId: brief.id });
  if (outcome === "done") {
    const { status } = requireConversation(context, actor, conversationId);
    if (status === "open") {
      reportForNow(context, actor, conversationId, report);
      endTurn(context, codeHash);
    } else {
      finishSide(context, actor, conversationId, report);
    }
    if (action !== undefined) proposeAction(context, actor, conversationId, action);
    // An ended conversation has only this one report left, so it is always told.
    const isNoticeDue =
      status !== "open" ||
      claimReportNotice(context, actor, { conversationId, hasAction: action !== undefined });
    return { asked: null, wait: null, isNoticeDue };
  }
  const side = { conversationId, personId: actor.personId };
  if (outcome === "needs_owner") {
    saveReport(context, side, { status: "needs_owner", ...report });
    const text = checkQuestion(question);
    askOwner(context, side, { question: text, codeHash, brief });
    endTurn(context, codeHash);
    const friendNames = brief.friends.map(({ name }) => name);
    return { asked: { text, friendNames }, wait: null, isNoticeDue: false };
  }
  endTurn(context, codeHash);
  restartRefusedTurn(context, side, openedAt);
  const wait = canWait ? startWait(context, side, { codeHash, brief }) : null;
  return { asked: null, wait, isNoticeDue: false };
}
