import { LIMITS } from "./limits.js";
import { closeQuestion } from "./questions.js";
import { createSecret, hashSecret } from "./secrets.js";
import { endWait } from "./waits.js";

/**
 * Makes the one-time code a woken session needs, replacing that conversation's earlier one.
 * @param {import("./log.js").Context} context
 * @param {string} personId
 * @param {string} conversationId
 */
export function startTurn(context, personId, conversationId) {
  const { sql, now } = context;
  closeQuestion(context, { conversationId, personId });
  endWait(context, { conversationId, personId });
  const code = createSecret();
  sql.exec(
    `INSERT OR REPLACE INTO turns (code_hash, person_id, conversation_id, last_seen_at, expires_at)
     VALUES (?, ?, ?, ?, ?)`,
    hashSecret(code),
    personId,
    conversationId,
    now,
    now + LIMITS.turnStartMs,
  );
  return code;
}
