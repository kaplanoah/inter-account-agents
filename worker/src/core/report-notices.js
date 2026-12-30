import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";

/**
 * Whether someone's phone should hear of a new report, and if so, records that it does. Soon after
 * the last one it stays silent, so that nobody else's messages can keep it ringing. An action has its
 * own count, because it needs a decision.
 * @param {import("./log.js").Context} context
 * @param {import("./log.js").Actor} actor
 * @param {{ conversationId: string, hasAction: boolean }} report
 */
export function claimReportNotice(context, actor, { conversationId, hasAction }) {
  const action = hasAction ? "notify_of_action" : "notify_of_report";
  const recent = context.sql
    .exec(
      `SELECT 1 FROM log WHERE person_id = ? AND action = ? AND at > ? AND conversation_id = ?
       LIMIT 1`,
      actor.personId,
      action,
      context.now - LIMITS.reportNoticeGapMs,
      conversationId,
    )
    .toArray();
  if (recent.length > 0) return false;
  recordInLog(context, actor, action, { conversationId });
  return true;
}
