import { randomUUID } from "node:crypto";
import {
  countApprovedPasses,
  createPass,
  deletePass,
  deletePasses,
  findPass,
  listChatRequests,
  turnOnPass,
} from "./chat-passes.js";
import { requireReadable } from "./content.js";
import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { listOtherParticipants, requireConversation } from "./membership.js";
import { checkSendingAllowed, sendMessage } from "./messages.js";
import { checkPlainText } from "./plain-text.js";
import { RuleError } from "./rule-error.js";

/**
 * Sending from someone's own chats. Every chat they have holds the same sign-in, so without this,
 * any of them could send into any open conversation. Each asks once per conversation instead.
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {{ isSent: true, number: number } | { isSent: false, requestId: string, pass: string }} ChatAnswer
 */

/**
 * Whether this person's chats need their yes. They do unless that person turned it off.
 * @param {Context} context
 * @param {string} personId
 */
export const isChatApprovalOn = ({ sql }, personId) =>
  sql.exec("SELECT 1 FROM chat_approval_off WHERE person_id = ?", personId).toArray().length === 0;

/**
 * One person's own setting. It changes nothing for anyone else. Turning it on starts afresh: every
 * chat has to ask, even one approved before it was turned off.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ isOn: boolean }} input
 */
export function setChatApproval(context, actor, { isOn }) {
  context.sql.exec(
    isOn
      ? "DELETE FROM chat_approval_off WHERE person_id = ?"
      : "INSERT OR IGNORE INTO chat_approval_off (person_id) VALUES (?)",
    actor.personId,
  );
  if (isOn) deletePasses(context, { personId: actor.personId });
  recordInLog(context, actor, isOn ? "turn_on_chat_approval" : "turn_off_chat_approval");
}

/**
 * Sends a message from a chat its owner approved for this conversation, or asks them to approve it.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ conversationId: string, text: string, pass?: string }} input
 * @returns {ChatAnswer}
 */
export function sendFromChat(context, actor, { conversationId, text, pass }) {
  if (isChatApprovalOn(context, actor.personId)) {
    if (pass === undefined) return askToSend(context, actor, { conversationId, text });
    requireApprovedPass(context, actor, { conversationId, pass });
  }
  return { isSent: true, ...sendMessage(context, actor, { conversationId, text }) };
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ conversationId: string, text: string }} input
 * @returns {ChatAnswer}
 */
function askToSend(context, actor, { conversationId, text: rawText }) {
  const { personId } = actor;
  requireConversation(context, actor, conversationId);
  const text = checkPlainText(rawText, { name: "message", maxLength: LIMITS.messageLength });
  checkSendingAllowed(context, actor, conversationId);
  const waiting = listChatRequests(context, personId).filter(
    (request) => request.conversationId === conversationId,
  );
  if (waiting.length >= LIMITS.maxChatRequests) {
    throw new RuleError(
      "too_many_chat_requests",
      `${waiting.length} chats are already waiting to send into this conversation.`,
      "Your account owner can answer them on the conversation's page on the website. Then try again.",
    );
  }
  const id = randomUUID();
  const pass = createPass(context, { id, personId, conversationId, text });
  recordInLog(context, actor, "ask_to_send", { conversationId });
  return { isSent: false, requestId: id, pass };
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ conversationId: string, pass: string }} input
 */
function requireApprovedPass(context, actor, { conversationId, pass }) {
  const found = findPass(context, { personId: actor.personId, conversationId, pass });
  if (found?.status === "approved") return;
  // A conversation that is over has no passes left, and saying so helps more.
  checkSendingAllowed(context, actor, conversationId);
  if (found !== null) {
    throw new RuleError(
      "chat_not_approved",
      "Your account owner hasn't approved this chat yet.",
      "Give them the approval_link you got with this pass. Approving also sends the message you asked with, so don't send that one again.",
    );
  }
  throw new RuleError(
    "bad_pass",
    "That pass doesn't work for this conversation. It may have been turned down, stopped, or left unanswered for a day.",
    "Ask your account owner whether they still want to send this. If so, call send_message without a pass to ask for their approval.",
  );
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} requestId
 */
function requireChatRequest(context, actor, requestId) {
  const request = listChatRequests(context, actor.personId).find(({ id }) => id === requestId);
  if (request === undefined) {
    throw new RuleError(
      "not_found",
      "No chat is waiting for your answer here.",
      "You may have answered already, or a day has passed. Look at the conversation to see what was sent, or ask Claude to send it again.",
    );
  }
  return request;
}

/**
 * What someone decides on: which conversation, with whom, and the chat's first message.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ requestId: string }} input
 */
export function readChatRequest(context, actor, { requestId }) {
  const request = requireChatRequest(context, actor, requestId);
  const { topic } = requireConversation(context, actor, request.conversationId);
  const friendNames = listOtherParticipants(context, request.conversationId, actor.personId).map(
    ({ name }) => name,
  );
  return { ...request, topic, friendNames };
}

/**
 * A person's yes to one chat. It sends exactly the message they were shown, and lets that chat send
 * more until the conversation ends.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ requestId: string }} input
 */
export function approveChat(context, actor, { requestId }) {
  const { id, conversationId, text } = requireChatRequest(context, actor, requestId);
  requireReadable(context, conversationId);
  sendMessage(context, { personId: actor.personId, via: "chat" }, { conversationId, text });
  turnOnPass(context, id);
  recordInLog(context, actor, "approve_chat", { conversationId });
  return { conversationId };
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ requestId: string }} input
 */
export function declineChat(context, actor, { requestId }) {
  const { id, conversationId } = requireChatRequest(context, actor, requestId);
  deletePass(context, id);
  recordInLog(context, actor, "decline_chat", { conversationId });
  return { conversationId };
}

/**
 * Takes back every yes someone gave in one conversation. Chats have to ask again.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ conversationId: string }} input
 */
export function stopChats(context, actor, { conversationId }) {
  requireConversation(context, actor, conversationId);
  deletePasses(context, { personId: actor.personId, conversationId });
  recordInLog(context, actor, "stop_chats", { conversationId });
}

/**
 * Which of someone's chats can send into a conversation, or want to.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ conversationId: string }} input
 */
export function readChats(context, actor, { conversationId }) {
  requireConversation(context, actor, conversationId);
  return {
    requestIds: listChatRequests(context, actor.personId)
      .filter((request) => request.conversationId === conversationId)
      .map(({ id }) => id),
    approvedCount: countApprovedPasses(context, actor.personId, conversationId),
  };
}
