import { randomUUID } from "node:crypto";
import { encryptContent, readContent } from "./content.js";
import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { listOtherParticipants, openTopic, requireConversation } from "./membership.js";
import { checkSendingAllowed } from "./messages.js";
import { checkPlainText } from "./plain-text.js";
import { RuleError } from "./rule-error.js";
import { createSecret, hashSecret } from "./secrets.js";

/**
 * A chat can offer text for a conversation only in answer to a request, whose code its owner gets
 * on the website and gives to the chat they choose. The server can't tell chats apart, so the code
 * is what keeps every other chat out.
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {{ id: string, conversationId: string, wanted: string, topic: string, isTopicTheirs: boolean, friendNames: string[] }} ShareRequest
 */

const refuseClosedRequest = () =>
  new RuleError(
    "request_closed",
    "That request is no longer open.",
    'Open the conversation on the website. To share something, select "Share from a chat" there.',
  );

/**
 * @param {Context} context
 * @param {import("./schema.js").Row} row
 * @returns {ShareRequest}
 */
function describeRequest(context, row) {
  const { id, conversation_id: conversationId, person_id: personId } = row;
  const place = /** @type {const} */ ({ conversationId, column: "wanted", ownerId: id });
  return {
    id,
    conversationId,
    wanted: readContent(context, place, row.wanted),
    topic: openTopic(context, { ...row, id: conversationId }),
    isTopicTheirs: row.created_by !== personId,
    friendNames: listOtherParticipants(context, conversationId, personId).map(({ name }) => name),
  };
}

const REQUESTS = `SELECT share_requests.*, topic, created_by FROM share_requests
  JOIN conversations ON conversations.id = conversation_id
  WHERE share_requests.status = 'open'`;

/**
 * One of the asker's own open requests. Nobody can read anyone else's.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ requestId: string }} input
 */
export function requireRequest(context, { personId }, { requestId }) {
  const [row] = context.sql
    .exec(`${REQUESTS} AND share_requests.id = ? AND person_id = ?`, requestId, personId)
    .toArray();
  if (row === undefined) throw refuseClosedRequest();
  return describeRequest(context, row);
}

/**
 * Opens a request because its owner wants to share something, or gives the one that is already open.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ conversationId: string }} input
 */
export function offerShare(context, actor, { conversationId }) {
  const { sql, now } = context;
  requireConversation(context, actor, conversationId);
  checkSendingAllowed(context, actor, conversationId);
  const [open] = sql
    .exec(
      `SELECT id FROM share_requests
       WHERE conversation_id = ? AND person_id = ? AND kind = 'offered' AND status = 'open'`,
      conversationId,
      actor.personId,
    )
    .toArray();
  if (open !== undefined) return { requestId: /** @type {string} */ (open.id) };
  const requestId = randomUUID();
  sql.exec(
    `INSERT INTO share_requests (id, conversation_id, person_id, kind, status, changed_at)
     VALUES (?, ?, ?, 'offered', 'open', ?)`,
    requestId,
    conversationId,
    actor.personId,
    now,
  );
  recordInLog(context, actor, "offer_share", { conversationId });
  return { requestId };
}

/**
 * Makes the code for the one chat that may answer a request. A new one ends the one before it.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ requestId: string, wanted: string }} input What the chat is told to look for, in its
 *   owner's words.
 */
export function makeShareCode(context, actor, { requestId, wanted }) {
  const { sql, now } = context;
  const { conversationId } = requireRequest(context, actor, { requestId });
  checkSendingAllowed(context, actor, conversationId);
  const checkedWanted = checkPlainText(wanted, {
    name: "description of what to share",
    maxLength: LIMITS.shareWantedLength,
    isOptional: true,
  });
  const code = createSecret();
  sql.exec(
    `UPDATE share_requests SET wanted = ?, code_hash = ?, code_expires_at = ?, changed_at = ?
     WHERE id = ?`,
    encryptContent(
      context,
      { conversationId, column: "wanted", ownerId: requestId },
      checkedWanted,
    ),
    hashSecret(code),
    now + LIMITS.shareCodeMs,
    now,
    requestId,
  );
  recordInLog(context, actor, "make_share_code", { conversationId });
  return { code, requestId };
}

/**
 * The request a code belongs to, for the chat it was given to.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string }} input
 */
export function readRequestByCode(context, actor, { code }) {
  const [row] = context.sql
    .exec(
      `${REQUESTS} AND code_hash = ? AND person_id = ? AND code_expires_at > ?`,
      hashSecret(code),
      actor.personId,
      context.now,
    )
    .toArray();
  if (row === undefined) {
    throw new RuleError(
      "bad_code",
      "That code doesn't work. Each one works once, for a day.",
      "Ask your account owner to open the request on the server's website, and to make a new message for this chat.",
    );
  }
  const request = describeRequest(context, row);
  checkSendingAllowed(context, actor, request.conversationId);
  return request;
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ requestId: string }} input
 */
export function cancelRequest(context, actor, { requestId }) {
  const { conversationId } = requireRequest(context, actor, { requestId });
  context.sql.exec("DELETE FROM share_requests WHERE id = ?", requestId);
  recordInLog(context, actor, "cancel_share_request", { conversationId });
  return { conversationId };
}
