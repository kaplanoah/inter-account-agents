import { findApprovedBrief } from "./brief-lookup.js";
import { encryptContent, readContent } from "./content.js";
import { findConversationState, findOpenAction, findResumeTime } from "./conversation-state.js";
import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { findParticipant, listOtherParticipants, requireConversation } from "./membership.js";
import {
  closeEveryQuestion,
  closeQuestion,
  findOpenQuestion,
  listClaimedAnswers,
} from "./questions.js";
import { findConversationLife } from "./retention.js";
import { refuseOverConversation } from "./rule-error.js";
import { queueWakeup } from "./wakeups.js";
import { endWait, endWaitsInConversation } from "./waits.js";

/**
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {ReturnType<typeof describeConversation>} ConversationSummary
 * @typedef {{ number: number, senderName: string, isFromYou: boolean, via: string, text: string, sentAt: number }} Message
 */

/**
 * Opens a conversation once everyone in it has an approved brief, and wakes whoever speaks next:
 * its starter at first, and later the person whose new brief lets it carry on.
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} approverId
 */
export function openIfEveryoneApproved(context, conversationId, approverId) {
  const { sql } = context;
  const [{ missing }] = sql
    .exec(
      `SELECT COUNT(*) AS missing FROM participants WHERE conversation_id = ?1 AND NOT EXISTS (
         SELECT 1 FROM briefs WHERE briefs.conversation_id = ?1
           AND briefs.person_id = participants.person_id AND briefs.status = 'approved')`,
      conversationId,
    )
    .toArray();
  if (missing > 0) return;
  sql.exec("UPDATE conversations SET status = 'open' WHERE id = ?", conversationId);
  const [conversation] = sql
    .exec(
      `SELECT created_by, EXISTS (SELECT 1 FROM messages WHERE conversation_id = ?1) AS has_messages
       FROM conversations WHERE id = ?1`,
      conversationId,
    )
    .toArray();
  const nextSpeaker = conversation.has_messages ? approverId : conversation.created_by;
  queueWakeup(context, nextSpeaker, conversationId, { isForMessagesOnly: false });
}

/**
 * Finishes one person's side. The others get a last wake-up to report to their own people, and
 * the conversation ends once every side is done, or a day later.
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} conversationId
 * @param {{ note: string, nextStep: string }} report
 */
export function finishSide(context, actor, conversationId, { note, nextStep }) {
  const { sql, now } = context;
  const place = { conversationId, ownerId: actor.personId };
  sql.exec(
    `UPDATE participants SET status = 'done', note = ?, next_step = ?
     WHERE conversation_id = ? AND person_id = ?`,
    encryptContent(context, { ...place, column: "note" }, note),
    encryptContent(context, { ...place, column: "next_step" }, nextStep),
    conversationId,
    actor.personId,
  );
  sql.exec(
    `UPDATE briefs SET status = 'ended' WHERE conversation_id = ? AND person_id = ?
       AND status IN ('approved', 'proposed')`,
    conversationId,
    actor.personId,
  );
  sql.exec(
    "DELETE FROM turns WHERE conversation_id = ? AND person_id = ?",
    conversationId,
    actor.personId,
  );
  sql.exec(
    "DELETE FROM wakeups WHERE conversation_id = ? AND person_id = ? AND status = 'waiting'",
    conversationId,
    actor.personId,
  );
  closeQuestion(context, { conversationId, personId: actor.personId });
  endWait(context, { conversationId, personId: actor.personId });
  const [{ unfinished }] = sql
    .exec(
      `SELECT COUNT(*) AS unfinished FROM participants
       WHERE conversation_id = ? AND status IN ('active', 'needs_owner')`,
      conversationId,
    )
    .toArray();
  if (unfinished === 0) {
    endConversation(context, conversationId);
    return;
  }
  const [{ status }] = sql
    .exec("SELECT status FROM conversations WHERE id = ?", conversationId)
    .toArray();
  if (status === "closing") return;
  sql.exec(
    "UPDATE conversations SET status = 'closing', closing_at = ? WHERE id = ?",
    now,
    conversationId,
  );
  for (const other of listOtherParticipants(context, conversationId, actor.personId)) {
    if (findParticipant(context, conversationId, other.id)?.status !== "needs_owner") {
      queueWakeup(context, other.id, conversationId, { isForMessagesOnly: false });
    }
  }
}

/**
 * @param {Context} context
 * @param {string} conversationId
 */
export function endConversation(context, conversationId) {
  const { sql, now } = context;
  closeEveryQuestion(context, conversationId);
  endWaitsInConversation(context, conversationId);
  sql.exec(
    "UPDATE conversations SET status = 'ended', ended_at = ? WHERE id = ? AND status <> 'ended'",
    now,
    conversationId,
  );
  sql.exec(
    `UPDATE briefs SET status = 'ended'
     WHERE conversation_id = ? AND status IN ('approved', 'proposed')`,
    conversationId,
  );
  sql.exec("DELETE FROM turns WHERE conversation_id = ?", conversationId);
  sql.exec("DELETE FROM wakeups WHERE conversation_id = ? AND status = 'waiting'", conversationId);
}

/**
 * A person ending a conversation, or turning down an invitation. Anyone in it may, at any time. A
 * draft is deleted instead: kept as ended, it would show the other person a topic never sent to them.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ conversationId: string }} input
 */
export function stopConversation(context, actor, { conversationId }) {
  const { status, participant } = requireConversation(context, actor, conversationId);
  if (status === "ended" || participant.status === "done") {
    throw refuseOverConversation();
  }
  if (status === "open" || status === "closing") {
    finishSide(context, actor, conversationId, { note: "", nextStep: "" });
  } else if (status === "draft") {
    context.sql.exec("DELETE FROM conversations WHERE id = ?", conversationId);
  } else {
    endConversation(context, conversationId);
  }
  recordInLog(context, actor, "stop_conversation", { conversationId });
  return { isDeleted: status === "draft" };
}

/**
 * Deletes a conversation for everyone in it: messages, briefs, and reports. The log keeps only that
 * it happened.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ conversationId: string }} input
 */
export function deleteConversation(context, actor, { conversationId }) {
  requireConversation(context, actor, conversationId);
  context.sql.exec("DELETE FROM conversations WHERE id = ?", conversationId);
  recordInLog(context, actor, "delete_conversation", { conversationId });
}

/**
 * The newest messages, oldest first: all of them, those after `after`, or an older page of them.
 * @param {Context} context
 * @param {string} conversationId
 * @param {string} readerId
 * @param {{ after?: number, pagesBack?: number }} [part]
 * @returns {Message[]}
 */
export function listMessages(context, conversationId, readerId, { after = 0, pagesBack = 0 } = {}) {
  return context.sql
    .exec(
      `SELECT messages.*, name FROM messages JOIN people ON people.id = sender_id
       WHERE conversation_id = ? AND number > ? ORDER BY number DESC LIMIT ? OFFSET ?`,
      conversationId,
      after,
      LIMITS.messagesPerRead,
      pagesBack * LIMITS.messagesPerRead,
    )
    .toArray()
    .reverse()
    .map((row) => ({
      number: row.number,
      senderName: row.name,
      isFromYou: row.sender_id === readerId,
      via: row.via,
      text: readContent(
        context,
        { conversationId, column: "text", ownerId: row.sender_id },
        row.text,
      ),
      sentAt: row.sent_at,
    }));
}

/**
 * Whether a conversation has messages before these. Numbers count across the whole server, so the
 * first number alone doesn't say.
 * @param {Context} context
 * @param {string} conversationId
 * @param {Message[]} messages Oldest first.
 */
export function hasMessagesBefore({ sql }, conversationId, [first]) {
  if (first === undefined) return false;
  const earlier = sql.exec(
    "SELECT 1 FROM messages WHERE conversation_id = ? AND number < ? LIMIT 1",
    conversationId,
    first.number,
  );
  return earlier.toArray().length > 0;
}

/**
 * Everything one person may see of a conversation: a page of its messages, and their own brief and
 * report.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ conversationId: string, pagesBack?: number }} input
 */
export function readConversation(context, actor, { conversationId, pagesBack = 0 }) {
  const conversation = requireConversation(context, actor, conversationId);
  const messages = listMessages(context, conversationId, actor.personId, { pagesBack });
  // Without the key nobody has read them, so they stay unread for when it is found.
  if (context.findKey(conversationId) !== null) {
    context.sql.exec(
      `UPDATE participants SET person_read_to = MAX(person_read_to, ?)
       WHERE conversation_id = ? AND person_id = ?`,
      messages.at(-1)?.number ?? 0,
      conversationId,
      actor.personId,
    );
  }
  return {
    ...describeConversation(context, actor, conversation),
    brief: findApprovedBrief(context, conversationId, actor.personId),
    claimedAnswers: listClaimedAnswers(context, { conversationId, personId: actor.personId }),
    messages,
    pagesBack,
    hasEarlierMessages: hasMessagesBefore(context, conversationId, messages),
  };
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {ReturnType<typeof requireConversation>} conversation
 */
function describeConversation(context, actor, conversation) {
  const { id, topic, createdBy, status, participant } = conversation;
  const [{ unread }] = context.sql
    .exec(
      `SELECT COUNT(*) AS unread FROM messages
       WHERE conversation_id = ? AND sender_id <> ? AND number > ?`,
      id,
      actor.personId,
      participant.personReadTo,
    )
    .toArray();
  return {
    id,
    topic,
    status,
    isStartedByYou: createdBy === actor.personId,
    friendNames: listOtherParticipants(context, id, actor.personId).map(({ name }) => name),
    yourStatus: participant.status,
    question: findOpenQuestion(context, { conversationId: id, personId: actor.personId }),
    note: participant.note,
    nextStep: participant.nextStep,
    state: findConversationState(context, actor.personId, conversation),
    resumesAt: findResumeTime(context, id, actor.personId),
    openActionId: findOpenAction(context, id, actor.personId)?.id ?? null,
    unreadCount: /** @type {number} */ (unread),
    lifeDays: findConversationLife(context, id),
  };
}

/**
 * @param {Context} context
 * @param {Actor} actor
 */
export function listConversations(context, actor) {
  return context.sql
    .exec(
      `SELECT id FROM conversations JOIN participants ON conversation_id = id
       WHERE person_id = ?1 AND (conversations.status <> 'draft' OR created_by = ?1)
       ORDER BY created_at DESC LIMIT 100`,
      actor.personId,
    )
    .toArray()
    .map((row) =>
      describeConversation(context, actor, requireConversation(context, actor, row.id)),
    );
}
