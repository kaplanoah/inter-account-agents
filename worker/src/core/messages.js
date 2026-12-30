import { findApprovedBrief } from "./brief-lookup.js";
import { encryptContent, readContent } from "./content.js";
import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { listOtherParticipants, requireConversation } from "./membership.js";
import { findPerson, isServerPaused } from "./people.js";
import { checkPlainText } from "./plain-text.js";
import { closeQuestion, findOpenQuestion } from "./questions.js";
import { requireSendAllowed } from "./send-limit.js";
import { RuleError, refuseOverConversation } from "./rule-error.js";
import { queueWakeup } from "./wakeups.js";

/**
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 */

/**
 * Throws unless every rule for sending holds: nothing is switched off, the conversation is open,
 * and everyone in it has an approved brief with time and messages left.
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} conversationId
 */
function checkSendingAllowed(context, actor, conversationId) {
  if (isServerPaused(context)) {
    throw new RuleError(
      "server_paused",
      "The host has switched off all sending for now.",
      "Try again later, or ask them when it will be back.",
    );
  }
  if (findPerson(context, actor.personId)?.isPaused) {
    throw new RuleError(
      "paused",
      "Your off switch is on.",
      "To send again, turn your Claude back on at the server's website.",
    );
  }
  const { status } = requireConversation(context, actor, conversationId);
  if (status === "closing" || status === "ended") {
    throw refuseOverConversation();
  }
  if (status !== "open") {
    throw new RuleError(
      "not_approved",
      "Not everyone in this conversation has approved a brief.",
      "Approve yours if you haven't. Otherwise it starts once the other person approves theirs.",
    );
  }
  const everyone = [
    { id: actor.personId, name: null },
    ...listOtherParticipants(context, conversationId, actor.personId),
  ];
  for (const { id, name } of everyone) {
    const [whose, next] =
      name === null
        ? [
            "Your",
            "To go on, ask Claude to draft a new brief for this conversation, and approve it.",
          ]
        : [`${name}'s`, `To go on, ${name} has to approve a new brief. Let them know.`];
    const brief = findApprovedBrief(context, conversationId, id);
    if (brief === null || brief.endsAt <= context.now) {
      throw new RuleError("brief_ended", `${whose} brief has ended.`, next);
    }
    if (brief.messagesUsed >= brief.messageLimit) {
      throw new RuleError("message_limit", `${whose} brief has reached its message limit.`, next);
    }
  }
}

/**
 * The number of the message this one repeats, when a failed request is sent again.
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} conversationId
 * @param {string} text
 */
function findRepeatedMessage(context, actor, conversationId, text) {
  const { sql, now } = context;
  const [last] = sql
    .exec(
      "SELECT * FROM messages WHERE conversation_id = ? ORDER BY number DESC LIMIT 1",
      conversationId,
    )
    .toArray();
  const place = /** @type {const} */ ({ conversationId, column: "text", ownerId: actor.personId });
  const isRepeat =
    last?.sender_id === actor.personId &&
    readContent(context, place, last.text) === text &&
    now - last.sent_at < LIMITS.repeatedMessageMs;
  return isRepeat ? /** @type {number} */ (last.number) : null;
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} conversationId
 * @param {string} questionId
 */
function requireOpenQuestion(context, { personId }, conversationId, questionId) {
  if (findOpenQuestion(context, { conversationId, personId })?.id === questionId) return;
  throw new RuleError(
    "already_answered",
    "That question was already answered or closed, so nothing was sent.",
    "Call read_conversation, and tell your account owner what was sent. If they still want to send theirs, send it without question_id.",
  );
}

/**
 * Sends a message as the signed-in person: the sender is never taken from the request.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ conversationId: string, text: string, questionId?: string }} input A question it answers
 *   has to be open still, so that two chats can't both answer it.
 */
export function sendMessage(context, actor, { conversationId, text: rawText, questionId }) {
  const { sql, now } = context;
  requireConversation(context, actor, conversationId);
  const text = checkPlainText(rawText, { name: "message", maxLength: LIMITS.messageLength });
  const repeated = findRepeatedMessage(context, actor, conversationId, text);
  if (repeated !== null) return { number: repeated };
  if (questionId !== undefined) requireOpenQuestion(context, actor, conversationId, questionId);
  checkSendingAllowed(context, actor, conversationId);
  requireSendAllowed(context, actor.personId);
  const [{ number }] = sql
    .exec(
      `INSERT INTO messages (conversation_id, sender_id, via, text, sent_at)
       VALUES (?, ?, ?, ?, ?) RETURNING number`,
      conversationId,
      actor.personId,
      actor.via,
      encryptContent(context, { conversationId, column: "text", ownerId: actor.personId }, text),
      now,
    )
    .toArray();
  sql.exec(
    `UPDATE briefs SET messages_used = messages_used + 1
     WHERE conversation_id = ? AND status = 'approved'`,
    conversationId,
  );
  // Someone answering by hand has answered whatever their Claude was waiting to hear.
  sql.exec(
    `UPDATE participants SET status = 'active', note = '', next_step = ''
     WHERE conversation_id = ? AND person_id = ? AND status = 'needs_owner'`,
    conversationId,
    actor.personId,
  );
  closeQuestion(context, { conversationId, personId: actor.personId });
  const brief = findApprovedBrief(context, conversationId, actor.personId);
  recordInLog(context, actor, "send_message", { conversationId, briefId: brief?.id });
  const others = listOtherParticipants(context, conversationId, actor.personId);
  for (const { id } of others) {
    queueWakeup(context, id, conversationId, { isForMessagesOnly: true });
  }
  return { number: /** @type {number} */ (number) };
}
