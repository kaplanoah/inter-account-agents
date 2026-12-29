import { randomUUID } from "node:crypto";
import { findApprovedBrief } from "./brief-lookup.js";
import { encryptContent, readContent } from "./content.js";
import { LIMITS } from "./limits.js";
import { checkPlainText, hasLink } from "./plain-text.js";
import { RuleError } from "./rule-error.js";
import { hashSecret } from "./secrets.js";
import { endAllWaits } from "./waits.js";

/**
 * What a background Claude asks its owner. Its turn sleeps meanwhile, and does nothing. It wakes once,
 * if that Claude says its owner replied in its own chat. Anything that settles the question another
 * way, or stops that Claude, ends the sleep.
 * @typedef {import("./log.js").Context} Context
 * @typedef {{ conversationId: string, personId: string }} Side
 * @typedef {NonNullable<ReturnType<typeof findSleepingTurn>>} SleepingTurn
 */

/**
 * The question as it goes into a phone notification.
 * @param {unknown} value
 */
export function checkQuestion(value) {
  const rule = { name: "question", maxLength: LIMITS.questionLength, isOneLine: true };
  // The lock refuses every space but the plain one, such as the narrow one in some times.
  const question = checkPlainText(value, rule).replace(/\p{Zs}/gu, " ");
  // The lock refuses a notification with any of these, also inside an emoji.
  if (/\p{C}/u.test(question)) {
    throw new RuleError(
      "bad_text",
      "The question holds a character that a notification can't.",
      "Write it without emoji, and send it again.",
    );
  }
  if (hasLink(question)) {
    throw new RuleError(
      "bad_text",
      "The question holds something that looks like a link.",
      "Write it without web or email addresses, with a space after any full stop. Put the link in your note.",
    );
  }
  return question;
}

/**
 * Saves a question and puts the turn that asks it to sleep, for a day at most.
 * @param {Context} context
 * @param {Side} side
 * @param {{ question: string, codeHash: string, brief: import("./brief-lookup.js").Brief }} input
 */
export function askOwner(context, side, { question, codeHash, brief }) {
  closeQuestion(context, side);
  const place = { conversationId: side.conversationId, ownerId: side.personId };
  context.sql.exec(
    `INSERT INTO questions (id, conversation_id, person_id, brief_id, question, asked_at, code_hash,
       sleeps_until)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    randomUUID(),
    side.conversationId,
    side.personId,
    brief.id,
    encryptContent(context, { ...place, column: "question" }, question),
    context.now,
    codeHash,
    Math.min(context.now + LIMITS.questionSleepMs, brief.endsAt),
  );
}

/**
 * The question someone's background Claude is waiting to have answered.
 * @param {Context} context
 * @param {Side} side
 */
export function findOpenQuestion(context, { conversationId, personId }) {
  const [row] = context.sql
    .exec(
      `SELECT * FROM questions
       WHERE conversation_id = ? AND person_id = ? AND answered_at IS NULL`,
      conversationId,
      personId,
    )
    .toArray();
  if (row === undefined) return null;
  const place = /** @type {const} */ ({ conversationId, column: "question", ownerId: personId });
  return {
    id: /** @type {string} */ (row.id),
    text: readContent(context, place, row.question),
    askedAt: /** @type {number} */ (row.asked_at),
    canReplyThere: row.code_hash !== null && row.sleeps_until > context.now,
  };
}

/**
 * The sleeping turn a code belongs to, if its question is still open and its brief still holds.
 * @param {Context} context
 * @param {string} personId
 * @param {string} code
 */
export function findSleepingTurn(context, personId, code) {
  const [row] = context.sql
    .exec(
      `SELECT * FROM questions
       WHERE code_hash = ? AND person_id = ? AND answered_at IS NULL AND sleeps_until > ?`,
      hashSecret(code),
      personId,
      context.now,
    )
    .toArray();
  if (row === undefined) return null;
  const brief = findApprovedBrief(context, row.conversation_id, personId);
  if (brief === null || brief.id !== row.brief_id || brief.endsAt <= context.now) return null;
  return {
    questionId: /** @type {string} */ (row.id),
    conversationId: /** @type {string} */ (row.conversation_id),
    brief,
  };
}

/**
 * Keeps the answer a background Claude says its owner gave. Only that Claude's word stands behind it.
 * @param {Context} context
 * @param {Side} side
 * @param {{ questionId: string, answer: string }} input
 */
export function saveClaimedAnswer(context, { conversationId, personId }, { questionId, answer }) {
  const place = /** @type {const} */ ({ conversationId, column: "answer", ownerId: personId });
  context.sql.exec(
    "UPDATE questions SET answer = ?, answered_at = ?, code_hash = NULL WHERE id = ?",
    encryptContent(context, place, answer),
    context.now,
    questionId,
  );
}

/**
 * The answers someone's background Claude says it got, oldest first.
 * @param {Context} context
 * @param {Side} side
 */
export function listClaimedAnswers(context, { conversationId, personId }) {
  const place = { conversationId, ownerId: personId };
  return context.sql
    .exec(
      `SELECT * FROM questions
       WHERE conversation_id = ? AND person_id = ? AND answered_at IS NOT NULL ORDER BY answered_at`,
      conversationId,
      personId,
    )
    .toArray()
    .map((row) => ({
      briefId: /** @type {string} */ (row.brief_id),
      question: readContent(context, { ...place, column: "question" }, row.question),
      text: readContent(context, { ...place, column: "answer" }, row.answer),
      answeredAt: /** @type {number} */ (row.answered_at),
    }));
}

/**
 * Drops a question that was settled another way, with the turn that slept on it.
 * @param {Context} context
 * @param {Side} side
 */
export function closeQuestion({ sql }, { conversationId, personId }) {
  sql.exec(
    "DELETE FROM questions WHERE conversation_id = ? AND person_id = ? AND answered_at IS NULL",
    conversationId,
    personId,
  );
}

/**
 * Drops every open question in a conversation that has ended.
 * @param {Context} context
 * @param {string} conversationId
 */
export function closeEveryQuestion({ sql }, conversationId) {
  sql.exec(
    "DELETE FROM questions WHERE conversation_id = ? AND answered_at IS NULL",
    conversationId,
  );
}

/**
 * Ends the sleep of someone's turns, or everyone's, whoever they wait for. Their questions stay open,
 * to answer elsewhere.
 * @param {Context} context
 * @param {string} [personId]
 */
export function endSleep(context, personId) {
  endAllWaits(context, personId);
  context.sql.exec(
    "UPDATE questions SET code_hash = NULL WHERE ?1 IS NULL OR person_id = ?1",
    personId ?? null,
  );
}
