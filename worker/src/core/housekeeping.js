import { deleteOldOffers, findNextOfferEnd } from "../link/link-offers.js";
import { deleteOldLinkData } from "../link/link-retention.js";
import { endOldLinkTurns, findNextLinkStart } from "../link/link-starts.js";
import { endOldSendings, findNextSendingTime } from "../link/link-sendings.js";
import { endConversation } from "./conversations.js";
import { holdTask } from "./holds.js";
import { findNextNoticeTime } from "./invitation-notices.js";
import { DAY_MS, LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { deleteOldContent, deleteOldConversations } from "./retention.js";
import { readTaskStatus, saveTaskStatus } from "./task-status.js";
import { queueWakeup } from "./wakeups.js";

/** @typedef {import("./log.js").Context} Context */

/**
 * Applies everything that happens because time passed: briefs and turns end, and old data goes.
 * @param {Context} context
 */
export function tidyUp(context) {
  endOldBriefs(context);
  endOldTurns(context);
  endOldLinkTurns(context);
  endOldConversations(context);
  deleteOldContent(context);
  deleteOldConversations(context);
  deleteOldData(context);
  endOldSendings(context);
  deleteOldOffers(context);
  deleteOldLinkData(context);
}

/** @param {Context} context */
function endOldBriefs(context) {
  const { sql, now } = context;
  const ended = sql
    .exec(
      `UPDATE briefs SET status = 'ended' WHERE status = 'approved' AND ends_at <= ?
       RETURNING id, person_id, conversation_id`,
      now,
    )
    .toArray();
  for (const brief of ended) {
    // Its Claude was stopped by the date, so the silence that follows says nothing about its task.
    sql.exec(
      "DELETE FROM turns WHERE person_id = ? AND conversation_id = ?",
      brief.person_id,
      brief.conversation_id,
    );
    recordInLog(context, { personId: brief.person_id, via: "server" }, "end_brief", {
      conversationId: brief.conversation_id,
      briefId: brief.id,
    });
  }
  // A conversation nobody has renewed in time is over. A proposal gives its owner longer to decide,
  // but only so long after the last approved brief, or a Claude could keep it open by itself.
  const abandoned = sql
    .exec(
      `SELECT id FROM conversations WHERE status IN ('invited', 'open', 'closing') AND NOT EXISTS (
         SELECT 1 FROM briefs WHERE conversation_id = conversations.id
           AND (briefs.status = 'approved'
             OR (briefs.status = 'ended' AND ends_at > ?1)
             OR (briefs.status = 'ended' AND ends_at > ?2 AND EXISTS (
               SELECT 1 FROM briefs AS proposal WHERE proposal.conversation_id = conversations.id
                 AND proposal.status = 'proposed'))))`,
      now - LIMITS.renewalGraceMs,
      now - LIMITS.proposalLifeMs,
    )
    .toArray();
  for (const { id } of abandoned) endConversation(context, id);
}

/** @param {Context} context */
function endOldTurns(context) {
  const { sql, now } = context;
  const expired = sql
    .exec(
      "DELETE FROM turns WHERE expires_at <= ? RETURNING person_id, conversation_id, is_opened",
      now,
    )
    .toArray();
  for (const turn of expired) {
    if (isStartUnconfirmed(context, turn) || hasAnswered(context, turn)) continue;
    // It never opened its turn, or broke off before answering, so the other person is still waiting.
    const personId = turn.person_id;
    // A task that has worked before most likely met a limit. One that never has needs fixing.
    const hasWorked = turn.is_opened === 1 || readTaskStatus(context, personId)?.status === "works";
    if (!hasWorked) saveTaskStatus(context, personId, "unanswered");
    holdTask(context, personId, hasWorked ? "resting" : "broken");
    queueWakeup(context, personId, turn.conversation_id, { isForMessagesOnly: false });
  }
}

/**
 * Whether the wake-up behind a turn is still being tried, so nothing is known to have started.
 * @param {Context} context
 * @param {import("./schema.js").Row} turn
 */
function isStartUnconfirmed({ sql }, turn) {
  if (turn.is_opened === 1) return false;
  return (
    sql
      .exec(
        `SELECT 1 FROM wakeups WHERE status = 'waiting' AND attempts > 0
           AND person_id = ? AND conversation_id = ?`,
        turn.person_id,
        turn.conversation_id,
      )
      .toArray().length > 0
  );
}

/**
 * Whether a session that ran out of time had at least said its piece.
 * @param {Context} context
 * @param {import("./schema.js").Row} turn
 */
function hasAnswered({ sql }, turn) {
  const [last] = sql
    .exec(
      "SELECT sender_id FROM messages WHERE conversation_id = ? ORDER BY number DESC LIMIT 1",
      turn.conversation_id,
    )
    .toArray();
  return turn.is_opened === 1 && last?.sender_id === turn.person_id;
}

/**
 * Ends the conversations someone ended a while ago, and invitations nobody answered.
 * @param {Context} context
 */
function endOldConversations(context) {
  const old = context.sql
    .exec(
      `SELECT id FROM conversations WHERE status = 'closing' AND closing_at <= ?
         OR status = 'invited' AND created_at <= ?`,
      context.now - LIMITS.closingMs,
      context.now - LIMITS.invitationLifeMs,
    )
    .toArray();
  for (const { id } of old) endConversation(context, id);
}

/** @param {Context} context */
function deleteOldData({ sql, now }) {
  sql.exec(
    "DELETE FROM briefs WHERE status = 'proposed' AND created_at <= ?",
    now - LIMITS.proposalLifeMs,
  );
  sql.exec(
    "DELETE FROM conversations WHERE status = 'draft' AND created_at <= ?",
    now - LIMITS.proposalLifeMs,
  );
  // An earlier version ended drafts, which showed them to the other person. Only approving a brief
  // changes its writer's own status, so that tells such a draft from a conversation.
  sql.exec(
    `DELETE FROM conversations WHERE status = 'ended' AND EXISTS (
       SELECT 1 FROM participants WHERE conversation_id = conversations.id
         AND person_id = created_by AND status = 'invited')`,
  );
  // Someone removed stays only while a conversation still shows what they wrote.
  sql.exec(
    `DELETE FROM people WHERE status = 'removed' AND NOT EXISTS (
       SELECT 1 FROM participants WHERE person_id = people.id)`,
  );
  sql.exec("DELETE FROM log WHERE at <= ?", now - LIMITS.logLifeMs);
  sql.exec("DELETE FROM web_sessions WHERE expires_at <= ?", now);
  sql.exec("DELETE FROM guard_checks WHERE started_at <= ?", now - LIMITS.turnLengthMs);
  sql.exec("DELETE FROM waits WHERE ends_at <= ?", now);
  sql.exec("DELETE FROM join_links WHERE expires_at <= ?", now);
  sql.exec("DELETE FROM join_requests WHERE requested_at <= ?", now - LIMITS.joinRequestMs);
  sql.exec("DELETE FROM wakeup_counts WHERE sent_at <= ?", now - LIMITS.deliveryRecordLifeMs);
  sql.exec(
    "DELETE FROM wakeups WHERE status = 'sent' AND due_at <= ?",
    now - LIMITS.deliveryRecordLifeMs,
  );
}

/**
 * When the server next has something to do on its own. At least daily, so old data always goes.
 * @param {Context} context
 */
export function findNextDueTime(context) {
  const { sql, now } = context;
  // Cloudflare allows five parts in one query like this, so a sixth needs a query of its own.
  const [{ due }] = sql
    .exec(
      `SELECT MIN(due) AS due FROM (
         SELECT MIN(due_at) AS due FROM wakeups JOIN people ON people.id = person_id
           WHERE wakeups.status = 'waiting' AND is_paused = 0
             AND NOT EXISTS (SELECT 1 FROM guard_failures WHERE guard_failures.person_id = people.id)
             AND NOT EXISTS (SELECT 1 FROM settings WHERE name = 'server_paused')
         UNION ALL SELECT MIN(expires_at) FROM turns
         UNION ALL SELECT MIN(delete_at) FROM unused_keys
         UNION ALL SELECT MIN(ends_at) FROM briefs WHERE status = 'approved'
         UNION ALL SELECT MIN(closing_at) + ? FROM conversations WHERE status = 'closing')`,
      LIMITS.closingMs,
    )
    .toArray();
  const [linkKey] = sql.exec("SELECT MIN(delete_at) AS due FROM link_unused_keys").toArray();
  const [oldKey] = sql.exec("SELECT MIN(delete_at) AS due FROM instruction_unused_keys").toArray();
  return Math.min(
    due ?? Infinity,
    oldKey.due ?? Infinity,
    linkKey.due ?? Infinity,
    findNextLinkStart(context) ?? Infinity,
    findNextSendingTime(context) ?? Infinity,
    findNextOfferEnd(context) ?? Infinity,
    findNextNoticeTime(context) ?? Infinity,
    now + DAY_MS,
  );
}
