import { randomUUID } from "node:crypto";
import { encryptContent, readContent, requireReadable } from "./content.js";
import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { requireConversation } from "./membership.js";
import { checkSendingAllowed } from "./messages.js";
import { checkPlainText } from "./plain-text.js";
import { RuleError } from "./rule-error.js";
import { settleQuestion } from "./share-cleanup.js";
import { readRequestByCode, requireRequest } from "./share-requests.js";
import { queueWakeup } from "./wakeups.js";

/**
 * Text that one side's background Claude may tell the friend, on top of its brief. A chat drafts it,
 * and only its owner's yes to the exact text lets the background Claude have it.
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {{ id: string, text: string, approvedAt: number }} SharedNote
 */

/** @param {unknown} text */
export const checkShare = (text) =>
  checkPlainText(text, { name: "text to share", maxLength: LIMITS.shareLength });

/**
 * @param {Context} context
 * @param {{ id: string, conversationId: string }} share
 * @param {string} text
 */
const encryptShare = (context, { id, conversationId }, text) =>
  encryptContent(context, { conversationId, column: "shared_text", ownerId: id }, text);

/**
 * @param {Context} context
 * @param {import("./schema.js").Row} row
 * @returns {SharedNote}
 */
const readNote = (context, row) => ({
  id: row.id,
  text: readContent(
    context,
    { conversationId: row.conversation_id, column: "shared_text", ownerId: row.id },
    row.shared_text,
  ),
  approvedAt: row.changed_at,
});

/**
 * What someone has approved for their own background Claude to tell in one conversation.
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} personId
 */
export function listSharedNotes(context, conversationId, personId) {
  return context.sql
    .exec(
      `SELECT * FROM shares WHERE conversation_id = ? AND person_id = ? AND status = 'approved'
       ORDER BY changed_at, id`,
      conversationId,
      personId,
    )
    .toArray()
    .map((row) => readNote(context, row));
}

/**
 * Throws if a background Claude couldn't be given this text with the rest. It gets them all in one
 * answer, and nothing its owner approved may be left out unnoticed.
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} conversationId
 * @param {string} text
 */
function checkRoom(context, { personId }, conversationId, text) {
  const texts = listSharedNotes(context, conversationId, personId).map((note) => note.text);
  const length = [...texts, text].reduce((total, each) => total + JSON.stringify(each).length, 0);
  if (length > LIMITS.sharedNotesLength) {
    throw new RuleError(
      "no_room",
      "Together with what is already shared in this conversation, that is too much.",
      "Shorten it, or remove something shared earlier on the conversation's page.",
    );
  }
}

/**
 * Keeps a chat's draft until its owner decides. It uses the code up, and takes the place of an
 * earlier draft, which can't be approved any more.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string, text: string }} input
 */
export function proposeShare(context, actor, { code, text: rawText }) {
  const { sql, now } = context;
  const { id: requestId, conversationId, kind } = readRequestByCode(context, actor, { code });
  if (kind === "invitation") {
    throw new RuleError(
      "needs_a_brief",
      "That code answers an invitation, which needs a brief.",
      "Call propose_brief with the same request_code, and put this text in `share`.",
    );
  }
  const text = checkShare(rawText);
  checkRoom(context, actor, conversationId, text);
  const id = randomUUID();
  sql.exec("DELETE FROM shares WHERE request_id = ?", requestId);
  sql.exec(
    `INSERT INTO shares (id, conversation_id, person_id, request_id, status, shared_text, changed_at)
     VALUES (?, ?, ?, ?, 'proposed', ?, ?)`,
    id,
    conversationId,
    actor.personId,
    requestId,
    encryptShare(context, { id, conversationId }, text),
    now,
  );
  sql.exec(
    "UPDATE share_requests SET code_hash = NULL, code_expires_at = NULL, changed_at = ? WHERE id = ?",
    now,
    requestId,
  );
  recordInLog(context, actor, "propose_share", { conversationId });
  return { requestId };
}

/**
 * One of the asker's own requests, with the draft that waits for their answer, if there is one.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ requestId: string }} input
 */
export function readRequest(context, actor, { requestId }) {
  const request = requireRequest(context, actor, { requestId });
  const [row] = context.sql.exec("SELECT * FROM shares WHERE request_id = ?", requestId).toArray();
  if (row === undefined) return { ...request, draft: null };
  const { id, text } = readNote(context, row);
  return { ...request, draft: { id, text } };
}

/**
 * Requests whose draft waits for its owner's yes.
 * @param {Context} context
 * @param {Actor} actor
 */
export function listWaitingShares(context, actor) {
  return context.sql
    .exec(
      `SELECT request_id FROM shares
       WHERE person_id = ? AND status = 'proposed' AND request_id IS NOT NULL ORDER BY changed_at`,
      actor.personId,
    )
    .toArray()
    .map((row) => requireRequest(context, actor, { requestId: row.request_id }));
}

/**
 * Lets someone's background Claude carry on with what they just decided.
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} conversationId
 */
function wakeOwnSide(context, { personId }, conversationId) {
  settleQuestion(context, conversationId, personId);
  queueWakeup(context, personId, conversationId, { isForMessagesOnly: false });
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} shareId
 */
function requireDraft({ sql }, { personId }, shareId) {
  const [row] = sql
    .exec(
      `SELECT id, conversation_id, request_id FROM shares
       WHERE id = ? AND person_id = ? AND status = 'proposed' AND request_id IS NOT NULL`,
      shareId,
      personId,
    )
    .toArray();
  if (row === undefined) {
    throw new RuleError(
      "share_gone",
      "That text is no longer waiting for you. A newer one may have taken its place.",
      "Open the conversation on the website to see where it stands.",
    );
  }
  return {
    id: /** @type {string} */ (row.id),
    conversationId: /** @type {string} */ (row.conversation_id),
    requestId: /** @type {string} */ (row.request_id),
  };
}

/**
 * A person's yes to one draft. What they send is what is shared, so they can change it first, and
 * nothing can change after they have read it.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ shareId: string, text: string }} input
 */
export function approveShare(context, actor, { shareId, text }) {
  const { requestId } = requireDraft(context, actor, shareId);
  return answerRequestYourself(context, actor, { requestId, text });
}

/**
 * Saves what a person approved, just as they sent it.
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} conversationId
 * @param {string} rawText
 */
export function saveSharedNote(context, actor, conversationId, rawText) {
  const text = checkShare(rawText);
  checkRoom(context, actor, conversationId, text);
  const id = randomUUID();
  context.sql.exec(
    `INSERT INTO shares (id, conversation_id, person_id, status, shared_text, changed_at)
     VALUES (?, ?, ?, 'approved', ?, ?)`,
    id,
    conversationId,
    actor.personId,
    encryptShare(context, { id, conversationId }, text),
    context.now,
  );
  recordInLog(context, actor, "approve_share", { conversationId });
}

/**
 * Keeps a chat's draft with the brief it came with. Both wait for the same yes.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ briefId: string, conversationId: string, text: string }} draft
 */
export function proposeBriefShare(context, actor, { briefId, conversationId, text }) {
  const id = randomUUID();
  context.sql.exec(
    `INSERT INTO shares (id, conversation_id, person_id, brief_id, status, shared_text, changed_at)
     VALUES (?, ?, ?, ?, 'proposed', ?, ?)`,
    id,
    conversationId,
    actor.personId,
    briefId,
    encryptShare(context, { id, conversationId }, text),
    context.now,
  );
  recordInLog(context, actor, "propose_share", { conversationId, briefId });
}

/**
 * Shares what a person wrote or approved, and closes the request. A draft for it goes too.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ requestId: string, text: string }} input
 */
export function answerRequestYourself(context, actor, { requestId, text: rawText }) {
  const { conversationId } = requireRequest(context, actor, { requestId });
  requireReadable(context, conversationId);
  checkSendingAllowed(context, actor, conversationId);
  saveSharedNote(context, actor, conversationId, rawText);
  context.sql.exec("DELETE FROM share_requests WHERE id = ?", requestId);
  wakeOwnSide(context, actor, conversationId);
  return { conversationId };
}

/**
 * Deletes a draft. The request stays open, for another chat or another try.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ shareId: string }} input
 */
export function discardShare(context, actor, { shareId }) {
  const { requestId, conversationId } = requireDraft(context, actor, shareId);
  context.sql.exec("DELETE FROM shares WHERE id = ?", shareId);
  recordInLog(context, actor, "discard_share", { conversationId });
  return { requestId };
}

/**
 * A person's no. An offer of their own just goes. What their background Claude asked for is
 * remembered until the conversation ends, so that it tells the friend it can't help, and doesn't ask
 * for the same again.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ requestId: string }} input
 */
export function declineRequest(context, actor, { requestId }) {
  const { sql, now } = context;
  const { conversationId, kind } = requireRequest(context, actor, { requestId });
  recordInLog(context, actor, "decline_share_request", { conversationId });
  if (kind !== "asked") {
    sql.exec("DELETE FROM share_requests WHERE id = ?", requestId);
    return { conversationId };
  }
  sql.exec("DELETE FROM shares WHERE request_id = ?", requestId);
  sql.exec(
    `UPDATE share_requests SET status = 'declined', wanted = '', code_hash = NULL,
       code_expires_at = NULL, changed_at = ? WHERE id = ?`,
    now,
    requestId,
  );
  wakeOwnSide(context, actor, conversationId);
  return { conversationId };
}

/**
 * Takes a note away from someone's background Claude. What it already told stays told.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ conversationId: string, shareId: string }} input
 */
export function removeSharedNote(context, actor, { conversationId, shareId }) {
  requireConversation(context, actor, conversationId);
  context.sql.exec(
    `DELETE FROM shares WHERE id = ? AND conversation_id = ? AND person_id = ?
       AND status = 'approved'`,
    shareId,
    conversationId,
    actor.personId,
  );
  recordInLog(context, actor, "remove_shared_note", { conversationId });
}
