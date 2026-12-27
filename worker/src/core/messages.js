import { addAlert } from "./alerts.js";
import { findApprovedBrief } from "./brief-lookup.js";
import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { listOtherParticipants, requireConversation } from "./membership.js";
import { findPerson, isServerPaused } from "./people.js";
import { checkPlainText } from "./plain-text.js";
import { RuleError } from "./rule-error.js";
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
    throw new RuleError("server_paused", "The host has switched off all sending for now.");
  }
  if (findPerson(context, actor.personId)?.isPaused) {
    throw new RuleError("paused", "Your off switch is on. Turn it off on the server's website.");
  }
  const { status } = requireConversation(context, actor, conversationId);
  if (status === "closing" || status === "ended") {
    throw new RuleError("conversation_over", "That conversation is over.");
  }
  if (status !== "open") {
    throw new RuleError("not_approved", "Not everyone in this conversation has approved a brief.");
  }
  const everyone = [
    { id: actor.personId, name: null },
    ...listOtherParticipants(context, conversationId, actor.personId),
  ];
  for (const { id, name } of everyone) {
    const whose = name === null ? "Your" : `${name}'s`;
    const brief = findApprovedBrief(context, conversationId, id);
    if (brief === null || brief.endsAt <= context.now) {
      throw new RuleError("brief_ended", `${whose} brief has ended. It takes a new one to go on.`);
    }
    if (brief.messagesUsed >= brief.messageLimit) {
      throw new RuleError(
        "message_limit",
        `${whose} brief has reached its message limit. It takes a new one to go on.`,
      );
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
function findRepeatedMessage({ sql, now }, actor, conversationId, text) {
  const [last] = sql
    .exec(
      "SELECT * FROM messages WHERE conversation_id = ? ORDER BY number DESC LIMIT 1",
      conversationId,
    )
    .toArray();
  const isRepeat =
    last?.sender_id === actor.personId &&
    last.text === text &&
    now - last.sent_at < LIMITS.repeatedMessageMs;
  return isRepeat ? /** @type {number} */ (last.number) : null;
}

/**
 * Sends a message as the signed-in person: the sender is never taken from the request.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ conversationId: string, text: string }} input
 */
export function sendMessage(context, actor, { conversationId, text: rawText }) {
  const { sql, now } = context;
  requireConversation(context, actor, conversationId);
  const text = checkPlainText(rawText, { name: "message", maxLength: LIMITS.messageLength });
  const repeated = findRepeatedMessage(context, actor, conversationId, text);
  if (repeated !== null) return { number: repeated };
  checkSendingAllowed(context, actor, conversationId);
  const [{ number }] = sql
    .exec(
      `INSERT INTO messages (conversation_id, sender_id, via, text, sent_at)
       VALUES (?, ?, ?, ?, ?) RETURNING number`,
      conversationId,
      actor.personId,
      actor.via,
      text,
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
    `UPDATE participants SET status = 'active', note = ''
     WHERE conversation_id = ? AND person_id = ? AND status = 'needs_owner'`,
    conversationId,
    actor.personId,
  );
  const brief = findApprovedBrief(context, conversationId, actor.personId);
  recordInLog(context, actor, "send_message", { conversationId, briefId: brief?.id });
  const others = listOtherParticipants(context, conversationId, actor.personId);
  for (const { id } of others) {
    queueWakeup(context, id, conversationId, { isForMessagesOnly: true });
  }
  for (const id of [actor.personId, ...others.map((other) => other.id)]) {
    const theirs = findApprovedBrief(context, conversationId, id);
    if (theirs !== null && theirs.messagesUsed >= theirs.messageLimit)
      addAlert(context, id, "limit");
  }
  return { number: /** @type {number} */ (number) };
}
