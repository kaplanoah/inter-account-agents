import { proposeAction } from "./agreed-actions.js";
import { findApprovedBrief } from "./brief-lookup.js";
import { encryptContent, requireReadable } from "./content.js";
import { finishSide, hasMessagesBefore, listMessages } from "./conversations.js";
import { isGuardRefusal } from "./guard.js";
import { forgetHold } from "./holds.js";
import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { requireConversation } from "./membership.js";
import { sendMessage } from "./messages.js";
import { keepNewestMessages } from "./newest-messages.js";
import { findPerson, isServerPaused } from "./people.js";
import { checkPlainText } from "./plain-text.js";
import { RuleError } from "./rule-error.js";
import { hashSecret } from "./secrets.js";
import { askForShare, listDeclinedAsks } from "./share-requests.js";
import { listSharedNotes } from "./shares.js";
import { holdUnguardedTask, resumeTask } from "./wakeups.js";

/**
 * A turn is one wake-up of a background Claude: it opens one conversation, for one person, for a
 * short time. Its code is all that session can use, so it can reach nothing else.
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 */

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} code
 */
function requireTurn(context, actor, code) {
  const { sql, now } = context;
  if (isServerPaused(context) || findPerson(context, actor.personId)?.isPaused) {
    throw new RuleError("paused", "The off switch is on.", "Stop here.");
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
    throw new RuleError("turn_over", "This turn is over.", "Stop here; nothing more is needed.");
  }
  sql.exec("UPDATE turns SET last_seen_at = ? WHERE code_hash = ?", now, turn.code_hash);
  return {
    codeHash: /** @type {string} */ (turn.code_hash),
    conversationId: /** @type {string} */ (turn.conversation_id),
    isOpened: turn.is_opened === 1,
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
 * Everything the server tells a woken Claude: one conversation and its owner's brief for it. Null if
 * its other tools aren't locked, and then its turn is over. What its owner shared, or wouldn't, comes
 * first and by itself, because it might not fit in one answer with the messages.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string, guardAnswer?: string, hasReadNotes?: boolean }} input Once a turn is
 *   open, its tools have been checked.
 */
export function openTurn(context, actor, { code, guardAnswer, hasReadNotes = false }) {
  const { codeHash, conversationId, isOpened, brief } = requireTurn(context, actor, code);
  if (!isOpened && guardAnswer === undefined) {
    throw new RuleError(
      "guard_unchecked",
      "This turn isn't open yet.",
      "Call open_turn with only the turn code first, and do what its `next` says.",
    );
  }
  const isChecked = isOpened && guardAnswer === undefined;
  if (!isChecked && !isGuardRefusal(guardAnswer ?? "")) {
    holdUnguardedTask(context, actor.personId, conversationId);
    recordInLog(context, actor, "miss_guard", { conversationId, briefId: brief.id });
    return null;
  }
  requireReadable(context, conversationId);
  if (!isOpened) {
    context.sql.exec(
      "UPDATE turns SET is_opened = 1, expires_at = ? WHERE code_hash = ?",
      context.now + LIMITS.turnLengthMs,
      codeHash,
    );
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
  const { status } = requireConversation(context, actor, conversationId);
  const ownerName = findPerson(context, actor.personId)?.name;
  const unreadNotes = hasReadNotes ? [] : listSharedNotes(context, conversationId, actor.personId);
  const declinedAsks = hasReadNotes
    ? []
    : listDeclinedAsks(context, conversationId, actor.personId);
  const about = { ownerName, brief, status, unreadNotes, declinedAsks };
  if (unreadNotes.length + declinedAsks.length > 0) {
    return { ...about, messages: [], hasEarlierMessages: false };
  }
  const messages = keepNewestMessages(
    listMessages(context, conversationId, actor.personId),
    LIMITS.turnMessagesLength,
  );
  markReadByBackground(context, conversationId, actor.personId, messages);
  return {
    ...about,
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
  const { codeHash, emptyWaits } = requireOpenTurn(context, actor, code);
  const count = emptyWaits + 1;
  context.sql.exec("UPDATE turns SET empty_waits = ? WHERE code_hash = ?", count, codeHash);
  const canWaitAgain = count < LIMITS.maxEmptyWaitsPerTurn;
  if (!canWaitAgain) endTurn(context, codeHash);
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
 * How a background Claude ends its session: waiting for the friend, asking its owner, or finished.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string, outcome: "waiting" | "needs_owner" | "done", note?: string, nextStep?: string, needs?: string, action?: import("./agreed-actions.js").ActionDraft }} input
 */
export function finishTurn(context, actor, { code, outcome, note, nextStep, needs, action }) {
  const { codeHash, conversationId, brief } = requireOpenTurn(context, actor, code);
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
  if (needs !== undefined && outcome !== "needs_owner") {
    throw new RuleError(
      "bad_needs",
      "You can ask for something only with outcome needs_owner.",
      "Leave `needs` out, or finish with needs_owner if you can't go on without it.",
    );
  }
  forgetHold(context, actor.personId);
  recordInLog(context, actor, `finish_turn_${outcome}`, { conversationId, briefId: brief.id });
  if (outcome === "done") {
    finishSide(context, actor, conversationId, report);
    if (action !== undefined) proposeAction(context, actor, conversationId, action);
    return;
  }
  if (outcome === "needs_owner") {
    const place = { conversationId, ownerId: actor.personId };
    context.sql.exec(
      `UPDATE participants SET status = 'needs_owner', note = ?, next_step = ?
       WHERE conversation_id = ? AND person_id = ?`,
      encryptContent(context, { ...place, column: "note" }, report.note),
      encryptContent(context, { ...place, column: "next_step" }, report.nextStep),
      conversationId,
      actor.personId,
    );
    if (needs !== undefined) askForShare(context, actor, conversationId, needs);
  }
  endTurn(context, codeHash);
}
