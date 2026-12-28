import { randomUUID } from "node:crypto";
import { readBrief } from "./brief-lookup.js";
import { encryptContent, requireReadable } from "./content.js";
import { DAY_MS, LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { openIfEveryoneApproved } from "./conversations.js";
import { queueInvitationNotice } from "./invitation-notices.js";
import { listOtherParticipants, requireConversation } from "./membership.js";
import { requireFriend } from "./people.js";
import { checkPlainText, checkWholeNumber } from "./plain-text.js";
import { saveConversationLife } from "./retention.js";
import { RuleError, refuseOverConversation } from "./rule-error.js";
import { dropBriefShare, settleQuestion } from "./share-cleanup.js";
import { useInvitationCode } from "./share-requests.js";
import { checkShare, proposeBriefShare, saveSharedNote } from "./shares.js";
import { forgetUnusedKey } from "./unused-keys.js";

/**
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {{ friendId?: string, friendAccount?: { signInId: string, username: string }, topic?: string, conversationId?: string, goal: string, mayShare?: string, mayAgree?: string, messageLimit?: number, days?: number, share?: string, requestCode?: string }} BriefDraft
 */

/**
 * @param {Context} context
 * @param {string} personId
 */
function checkOpenConversations({ sql }, personId) {
  const [{ count }] = sql
    .exec(
      `SELECT COUNT(*) AS count FROM conversations WHERE created_by = ? AND status <> 'ended'`,
      personId,
    )
    .toArray();
  if (count >= LIMITS.maxOpenConversationsPerPerson) {
    throw new RuleError(
      "too_many_conversations",
      `You already have ${count} unfinished conversations.`,
      "End one before starting another.",
    );
  }
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {BriefDraft} draft
 */
function checkNewConversation(context, actor, { topic, friendId, friendAccount }) {
  const friend = requireFriend(context, actor, { friendId, friendAccount });
  checkOpenConversations(context, actor.personId);
  return {
    friendId: friend,
    topic: checkPlainText(topic, {
      name: "topic",
      maxLength: LIMITS.topicLength,
      isOneLine: true,
    }),
  };
}

/** @param {BriefDraft} draft */
function checkBrief(draft) {
  const part = { maxLength: LIMITS.briefPartLength };
  return {
    goal: checkPlainText(draft.goal, { ...part, name: "goal" }),
    share: draft.share === undefined ? null : checkShare(draft.share),
    mayShare:
      checkPlainText(draft.mayShare, {
        ...part,
        name: "list of what may be shared",
        isOptional: true,
      }) || "Nothing private.",
    mayAgree:
      checkPlainText(draft.mayAgree, {
        ...part,
        name: "list of what may be agreed",
        isOptional: true,
      }) || "Nothing. Bring every commitment back to me.",
    messageLimit: checkWholeNumber(draft.messageLimit, {
      name: "message limit",
      min: 1,
      max: LIMITS.maxMessagesPerBrief,
      fallback: LIMITS.defaultMessagesPerBrief,
    }),
    days: checkWholeNumber(draft.days, {
      name: "number of days",
      min: 1,
      max: LIMITS.maxBriefDays,
      fallback: LIMITS.defaultBriefDays,
    }),
  };
}

/**
 * Whether a brief starts a conversation, rather than joining or renewing one.
 * @param {BriefDraft} draft
 */
export const startsConversation = ({ conversationId, requestCode }) =>
  conversationId === undefined && requestCode === undefined;

/**
 * Text can come with a brief only where its owner has just asked for it: at a new conversation, or
 * with the code for an invitation. In one that is under way, "Share from a chat" is the way.
 * @param {BriefDraft} draft
 */
function checkShareAllowed(draft) {
  if (draft.share === undefined || startsConversation(draft)) return;
  if (draft.requestCode !== undefined) return;
  throw new RuleError(
    "share_needs_code",
    "Text to share can come with a brief only when it starts a conversation, or answers an invitation with a request code.",
    "Leave `share` out. If your account owner wants to share something, they open the conversation on the server's website. It gives them a message for this chat.",
  );
}

/**
 * Counts a conversation that is about to start, before its key is made. Storing a key uses up a
 * daily allowance that signing in needs too, so nothing refused gets one, and nobody gets many.
 * @param {Context} context
 * @param {Actor} actor
 * @param {BriefDraft} draft
 */
export function countNewConversation(context, actor, draft) {
  checkNewConversation(context, actor, draft);
  checkBrief(draft);
  const { sql, now } = context;
  const [{ count }] = sql
    .exec(
      "SELECT COUNT(*) AS count FROM log WHERE person_id = ? AND action = 'start_conversation' AND at > ?",
      actor.personId,
      now - DAY_MS,
    )
    .toArray();
  if (count >= LIMITS.newConversationsPerPersonPerDay) {
    throw new RuleError(
      "too_many_new_conversations",
      `You have started ${count} conversations in the last day, which is the limit.`,
      "Try again tomorrow, or carry on one you already have, with its conversation_id.",
    );
  }
  recordInLog(context, actor, "start_conversation");
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {BriefDraft} draft
 */
function draftConversation(context, actor, draft) {
  const { friendId, topic } = checkNewConversation(context, actor, draft);
  const { sql, now, newConversationId: id } = context;
  if (id === undefined) throw new Error("No key was made for the new conversation.");
  forgetUnusedKey(context, id);
  const checkedTopic = checkPlainText(topic, {
    name: "topic",
    maxLength: LIMITS.topicLength,
    isOneLine: true,
  });
  sql.exec(
    `INSERT INTO conversations (id, topic, created_by, created_at, status)
     VALUES (?, ?, ?, ?, 'draft')`,
    id,
    encryptContent(
      context,
      { conversationId: id, column: "topic", ownerId: actor.personId },
      checkedTopic,
    ),
    actor.personId,
    now,
  );
  saveConversationLife(context, id);
  for (const personId of [actor.personId, friendId]) {
    sql.exec(
      "INSERT INTO participants (conversation_id, person_id, status) VALUES (?, ?, 'invited')",
      id,
      personId,
    );
  }
  return id;
}

/**
 * Writes down a brief for its owner to approve. Nothing it describes is allowed until then.
 * @param {Context} context
 * @param {Actor} actor
 * @param {BriefDraft} draft
 */
export function proposeBrief(context, actor, draft) {
  const { sql, now } = context;
  checkShareAllowed(draft);
  let conversationId =
    draft.requestCode === undefined
      ? draft.conversationId
      : useInvitationCode(context, actor, draft.requestCode).conversationId;
  if (conversationId === undefined) {
    conversationId = draftConversation(context, actor, draft);
  } else {
    const { status } = requireConversation(context, actor, conversationId);
    if (status === "closing" || status === "ended") {
      throw refuseOverConversation();
    }
  }
  sql.exec(
    `UPDATE briefs SET status = 'declined'
     WHERE conversation_id = ? AND person_id = ? AND status = 'proposed'`,
    conversationId,
    actor.personId,
  );
  dropBriefShare(context, conversationId, actor.personId);
  const { goal, mayShare, mayAgree, messageLimit, days, share } = checkBrief(draft);
  const id = randomUUID();
  const place = { conversationId, ownerId: id };
  sql.exec(
    `INSERT INTO briefs (id, conversation_id, person_id, status, goal, may_share, may_agree,
       message_limit, ends_at, created_at)
     VALUES (?, ?, ?, 'proposed', ?, ?, ?, ?, ?, ?)`,
    id,
    conversationId,
    actor.personId,
    encryptContent(context, { ...place, column: "goal" }, goal),
    encryptContent(context, { ...place, column: "may_share" }, mayShare),
    encryptContent(context, { ...place, column: "may_agree" }, mayAgree),
    messageLimit,
    now + days * DAY_MS,
    now,
  );
  if (share !== null) {
    proposeBriefShare(context, actor, { briefId: id, conversationId, text: share });
  }
  recordInLog(context, actor, "propose_brief", { conversationId, briefId: id });
  return readBrief(context, actor, { briefId: id });
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} briefId
 */
function requireProposedBrief(context, actor, briefId) {
  const brief = readBrief(context, actor, { briefId });
  if (brief.status !== "proposed") {
    throw new RuleError(
      "already_decided",
      "That brief has already been decided.",
      "Look at the conversation to see where it stands, or draft a new brief.",
    );
  }
  return brief;
}

/**
 * A person's yes. It is the only way a brief starts or widens (see `OPERATIONS`). What a chat drafted
 * to share with it is shared only as they send it back here, and goes otherwise.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ briefId: string, sharedText?: string }} input
 */
export function approveBrief(context, actor, { briefId, sharedText = "" }) {
  const { sql, now } = context;
  const brief = requireProposedBrief(context, actor, briefId);
  const { conversationId } = brief;
  requireReadable(context, conversationId);
  if (brief.endsAt <= now) {
    throw new RuleError(
      "brief_ended",
      "That brief's end date has passed.",
      "Ask Claude to draft a new one.",
    );
  }
  const { status } = requireConversation(context, actor, conversationId);
  if (status === "closing" || status === "ended") {
    throw refuseOverConversation();
  }
  sql.exec(
    `UPDATE briefs SET status = 'replaced'
     WHERE conversation_id = ? AND person_id = ? AND status = 'approved'`,
    conversationId,
    actor.personId,
  );
  sql.exec("UPDATE briefs SET status = 'approved' WHERE id = ?", briefId);
  settleQuestion(context, conversationId, actor.personId);
  dropBriefShare(context, conversationId, actor.personId);
  if (sharedText.trim() !== "") saveSharedNote(context, actor, conversationId, sharedText);
  sql.exec(
    `UPDATE participants SET status = 'active', note = '', next_step = ''
     WHERE conversation_id = ? AND person_id = ?`,
    conversationId,
    actor.personId,
  );
  recordInLog(context, actor, "approve_brief", { conversationId, briefId });
  if (status === "draft") {
    sql.exec("UPDATE conversations SET status = 'invited' WHERE id = ?", conversationId);
    for (const { id } of listOtherParticipants(context, conversationId, actor.personId)) {
      queueInvitationNotice(context, id);
    }
  }
  openIfEveryoneApproved(context, conversationId, actor.personId);
  return readBrief(context, actor, { briefId });
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ briefId: string }} input
 */
export function declineBrief(context, actor, { briefId }) {
  const { conversationId } = requireProposedBrief(context, actor, briefId);
  context.sql.exec("UPDATE briefs SET status = 'declined' WHERE id = ?", briefId);
  dropBriefShare(context, conversationId, actor.personId);
  context.sql.exec("DELETE FROM conversations WHERE id = ? AND status = 'draft'", conversationId);
  recordInLog(context, actor, "decline_brief", { conversationId, briefId });
}

/**
 * Briefs waiting for their owner's yes.
 * @param {Context} context
 * @param {Actor} actor
 */
export function listProposedBriefs(context, actor) {
  return context.sql
    .exec(
      "SELECT id FROM briefs WHERE person_id = ? AND status = 'proposed' ORDER BY created_at",
      actor.personId,
    )
    .toArray()
    .map((row) => readBrief(context, actor, { briefId: row.id }));
}
