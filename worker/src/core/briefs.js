import { randomUUID } from "node:crypto";
import { addAlert } from "./alerts.js";
import { readBrief } from "./brief-lookup.js";
import { DAY_MS, LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { openIfEveryoneApproved } from "./conversations.js";
import { listOtherParticipants, requireConversation } from "./membership.js";
import { findPerson } from "./people.js";
import { checkPlainText, checkWholeNumber } from "./plain-text.js";
import { RuleError, refuseOverConversation } from "./rule-error.js";

/**
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {{ friendId?: string, topic?: string, conversationId?: string, goal: string, mayShare?: string, mayAgree?: string, messageLimit?: number, days?: number }} BriefDraft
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
 * @param {{ friendId?: string, topic?: string }} input
 */
function draftConversation(context, actor, { friendId, topic }) {
  const friend = friendId === undefined ? null : findPerson(context, friendId);
  if (friend?.status !== "active" || friend.id === actor.personId) {
    throw new RuleError(
      "unknown_friend",
      "There is no friend with that id.",
      "Call check_conversations for the friends who are here. Someone who was invited shows up once they join.",
    );
  }
  checkOpenConversations(context, actor.personId);
  const { sql, now } = context;
  const id = randomUUID();
  sql.exec(
    `INSERT INTO conversations (id, topic, created_by, created_at, status)
     VALUES (?, ?, ?, ?, 'draft')`,
    id,
    checkPlainText(topic, { name: "topic", maxLength: LIMITS.topicLength, isOneLine: true }),
    actor.personId,
    now,
  );
  for (const personId of [actor.personId, friend.id]) {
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
  let conversationId = draft.conversationId;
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
  const part = { maxLength: LIMITS.briefPartLength };
  const id = randomUUID();
  sql.exec(
    `INSERT INTO briefs (id, conversation_id, person_id, status, goal, may_share, may_agree,
       message_limit, ends_at, created_at)
     VALUES (?, ?, ?, 'proposed', ?, ?, ?, ?, ?, ?)`,
    id,
    conversationId,
    actor.personId,
    checkPlainText(draft.goal, { ...part, name: "goal" }),
    checkPlainText(draft.mayShare, {
      ...part,
      name: "list of what may be shared",
      isOptional: true,
    }) || "Nothing private.",
    checkPlainText(draft.mayAgree, {
      ...part,
      name: "list of what may be agreed",
      isOptional: true,
    }) || "Nothing. Bring every commitment back to me.",
    checkWholeNumber(draft.messageLimit, {
      name: "message limit",
      min: 1,
      max: LIMITS.maxMessagesPerBrief,
      fallback: LIMITS.defaultMessagesPerBrief,
    }),
    now +
      DAY_MS *
        checkWholeNumber(draft.days, {
          name: "number of days",
          min: 1,
          max: LIMITS.maxBriefDays,
          fallback: LIMITS.defaultBriefDays,
        }),
    now,
  );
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
 * A person's yes. It is the only way a brief starts or widens (see `OPERATIONS`).
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ briefId: string }} input
 */
export function approveBrief(context, actor, { briefId }) {
  const { sql, now } = context;
  const brief = requireProposedBrief(context, actor, briefId);
  const { conversationId } = brief;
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
  sql.exec(
    `UPDATE participants SET status = 'active', note = '', next_step = ''
     WHERE conversation_id = ? AND person_id = ?`,
    conversationId,
    actor.personId,
  );
  recordInLog(context, actor, "approve_brief", { conversationId, briefId });
  if (status === "draft") {
    sql.exec("UPDATE conversations SET status = 'invited' WHERE id = ?", conversationId);
    for (const friend of listOtherParticipants(context, conversationId, actor.personId)) {
      addAlert(context, friend.id, "invitation");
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
