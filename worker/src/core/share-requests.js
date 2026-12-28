import { randomUUID } from "node:crypto";
import { encryptContent, readContent } from "./content.js";
import { DAY_MS, LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { listOtherParticipants, openTopic, requireConversation } from "./membership.js";
import { checkSendingAllowed } from "./messages.js";
import { checkPlainText, holdsLink } from "./plain-text.js";
import { RuleError } from "./rule-error.js";
import { createSecret, hashSecret } from "./secrets.js";

/**
 * A chat can offer text for a conversation only in answer to a request, whose code its owner gets
 * on the website and gives to the chat they choose. The server can't tell chats apart, so the code
 * is what keeps every other chat out.
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {{ id: string, conversationId: string, kind: "offered" | "asked" | "invitation", ask: string, wanted: string, topic: string, isTopicTheirs: boolean, friendNames: string[] }} ShareRequest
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
  const place = { conversationId, ownerId: id };
  return {
    id,
    conversationId,
    kind: row.kind,
    ask: readContent(context, { ...place, column: "ask" }, row.ask),
    wanted: readContent(context, { ...place, column: "wanted" }, row.wanted),
    topic: openTopic(context, { ...row, id: conversationId }),
    isTopicTheirs: row.created_by !== personId,
    friendNames: listOtherParticipants(context, conversationId, personId).map(({ name }) => name),
  };
}

const REQUESTS = `SELECT share_requests.*, topic, created_by FROM share_requests
  JOIN conversations ON conversations.id = conversation_id
  WHERE share_requests.status = 'open'`;

/**
 * One of the asker's own open requests with a page of its own. Nobody can read anyone else's.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ requestId: string }} input
 */
export function requireRequest(context, { personId }, { requestId }) {
  const [row] = context.sql
    .exec(
      `${REQUESTS} AND share_requests.id = ? AND person_id = ? AND kind <> 'invitation'`,
      requestId,
      personId,
    )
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
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} conversationId
 */
function checkRequestsToday({ sql, now }, { personId }, conversationId) {
  const [{ count }] = sql
    .exec(
      `SELECT COUNT(*) AS count FROM log WHERE person_id = ? AND conversation_id = ?
         AND action = 'ask_for_share' AND at > ?`,
      personId,
      conversationId,
      now - DAY_MS,
    )
    .toArray();
  if (count >= LIMITS.requestsPerConversationPerDay) {
    throw new RuleError(
      "too_many_requests",
      `You have asked your account owner for ${count} things in this conversation today, which is the limit.`,
      "Tell the other side you can't help with that, and call finish_turn again without `needs`.",
    );
  }
}

/**
 * Asks someone, for their background Claude, for what it doesn't have. A friend can bring this about,
 * so it is one short line, and only a few a day.
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} conversationId
 * @param {string} needs
 */
export function askForShare(context, actor, conversationId, needs) {
  const ask = checkPlainText(needs, {
    name: "line about what you need",
    maxLength: LIMITS.requestLength,
    isOneLine: true,
  });
  if (holdsLink(ask)) {
    throw new RuleError(
      "bad_needs",
      "What you need holds something that looks like a link.",
      "Write it in your own words, without web or email addresses, and send it again.",
    );
  }
  checkRequestsToday(context, actor, conversationId);
  const id = randomUUID();
  context.sql.exec(
    `INSERT INTO share_requests (id, conversation_id, person_id, kind, status, ask, changed_at)
     VALUES (?, ?, ?, 'asked', 'open', ?, ?)`,
    id,
    conversationId,
    actor.personId,
    encryptContent(context, { conversationId, column: "ask", ownerId: id }, ask),
    context.now,
  );
  recordInLog(context, actor, "ask_for_share", { conversationId });
}

/**
 * The open request of someone's background Claude in one conversation.
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} personId
 * @returns {string | null}
 */
export function findAskedRequest({ sql }, conversationId, personId) {
  const [row] = sql
    .exec(
      `SELECT id FROM share_requests
       WHERE conversation_id = ? AND person_id = ? AND kind = 'asked' AND status = 'open'`,
      conversationId,
      personId,
    )
    .toArray();
  return row?.id ?? null;
}

/**
 * What a background Claude asked for and its owner said no to, the newest ones.
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} personId
 */
export function listDeclinedAsks(context, conversationId, personId) {
  return context.sql
    .exec(
      `SELECT id, ask FROM share_requests
       WHERE conversation_id = ? AND person_id = ? AND status = 'declined'
       ORDER BY changed_at DESC, id LIMIT ?`,
      conversationId,
      personId,
      LIMITS.declinedRequestsShown,
    )
    .toArray()
    .map((row) =>
      readContent(context, { conversationId, column: "ask", ownerId: row.id }, row.ask),
    );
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
  const { conversationId, ask } = requireRequest(context, actor, { requestId });
  checkSendingAllowed(context, actor, conversationId);
  const words = checkPlainText(wanted, {
    name: "description of what to share",
    maxLength: LIMITS.shareWantedLength,
    isOptional: true,
  });
  // Left as it was, it isn't their own words, and the chat has to know that.
  const ownWords = words === ask ? "" : words;
  const code = createSecret();
  sql.exec(
    `UPDATE share_requests SET wanted = ?, code_hash = ?, code_expires_at = ?, changed_at = ?
     WHERE id = ?`,
    encryptContent(context, { conversationId, column: "wanted", ownerId: requestId }, ownWords),
    hashSecret(code),
    now + LIMITS.shareCodeMs,
    now,
    requestId,
  );
  recordInLog(context, actor, "make_share_code", { conversationId });
  return { code, requestId };
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} conversationId
 */
function requireInvitation(context, actor, conversationId) {
  const { status, participant } = requireConversation(context, actor, conversationId);
  if (status !== "invited" || participant.status !== "invited") {
    throw new RuleError(
      "not_an_invitation",
      "That invitation has already been answered, or is over.",
      "Look at the conversation to see where it stands.",
    );
  }
}

/**
 * Makes the code for the chat that is to answer an invitation, with a brief and maybe something to
 * share. A new one ends the one before it.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ conversationId: string }} input
 */
export function makeInvitationCode(context, actor, { conversationId }) {
  const { sql, now } = context;
  requireInvitation(context, actor, conversationId);
  const code = createSecret();
  sql.exec(
    `INSERT INTO share_requests
       (id, conversation_id, person_id, kind, status, code_hash, code_expires_at, changed_at)
     VALUES (?, ?, ?, 'invitation', 'open', ?, ?, ?)
     ON CONFLICT (conversation_id, person_id, kind) WHERE status = 'open' DO UPDATE SET
       code_hash = excluded.code_hash, code_expires_at = excluded.code_expires_at,
       changed_at = excluded.changed_at`,
    randomUUID(),
    conversationId,
    actor.personId,
    hashSecret(code),
    now + LIMITS.shareCodeMs,
    now,
  );
  recordInLog(context, actor, "make_invitation_code", { conversationId });
  return { code };
}

/**
 * Uses up the code for an invitation, for the brief that answers it.
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} code
 */
export function useInvitationCode(context, actor, code) {
  const { id, kind, conversationId } = readRequestByCode(context, actor, { code });
  if (kind !== "invitation") {
    throw new RuleError(
      "not_an_invitation",
      "That code is for text to share, not for a brief.",
      "Call propose_share with it.",
    );
  }
  context.sql.exec("DELETE FROM share_requests WHERE id = ?", id);
  return { conversationId };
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
  if (request.kind === "invitation") requireInvitation(context, actor, request.conversationId);
  else checkSendingAllowed(context, actor, request.conversationId);
  return request;
}
