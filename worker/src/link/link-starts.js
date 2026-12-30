import { countWakeup, findHold, holdTask } from "../core/holds.js";
import { DAY_MS, HOUR_MS, LIMITS } from "../core/limits.js";
import { createSecret, hashSecret } from "../core/secrets.js";
import { readTaskStatus, saveTaskStatus } from "../core/task-status.js";
import { readWakeSettings } from "../core/wakeups.js";
import { LINK_LIMITS } from "./link-limits.js";
import { recordOnLink } from "./link-log.js";
import { endLinkTurn } from "./link-turns.js";
import { findOpenLink } from "./links.js";

/**
 * When a linked system's message starts its owner's background Claude.
 *
 * Nothing is queued. A start is due as long as a message is unread and nothing stands in its way, so
 * whatever ends a pause, a limit, or a hold lets it go on by itself.
 * @typedef {import("../core/log.js").Context} Context
 * @typedef {import("../core/schema.js").Row} Row
 * @typedef {{ linkId: string, personId: string, fireUrl: string, sealedKey: string, turnCode: string }} LinkStart
 */

const START = "start";

/** @type {{ most: { one: number, all: number }, windowMs: number }[]} */
const START_LIMITS = [
  {
    most: { one: LINK_LIMITS.startsPerHour, all: LINK_LIMITS.startsPerHourForAll },
    windowMs: HOUR_MS,
  },
  {
    most: { one: LINK_LIMITS.startsPerDay, all: LINK_LIMITS.startsPerDayForAll },
    windowMs: DAY_MS,
  },
];

/**
 * When a link may start its owner's Claude again, or 0 if it may now. All links share a limit too, so
 * that they leave room for the conversations with people here.
 * @param {Context} context
 * @param {string} linkId
 */
function findLimitEnd({ sql, now }, linkId) {
  const ends = START_LIMITS.flatMap(({ most, windowMs }) =>
    [
      ...sql
        .exec(
          `SELECT at FROM link_log WHERE link_id = ? AND action = ? AND at > ?
         ORDER BY at DESC LIMIT 1 OFFSET ?`,
          linkId,
          START,
          now - windowMs,
          most.one - 1,
        )
        .toArray(),
      ...sql
        .exec(
          "SELECT at FROM link_log WHERE action = ? AND at > ? ORDER BY at DESC LIMIT 1 OFFSET ?",
          START,
          now - windowMs,
          most.all - 1,
        )
        .toArray(),
    ].map(({ at }) => at + windowMs),
  );
  return Math.max(0, ...ends);
}

/**
 * Until when the last start or turn on a link gets its chance.
 * @param {Row} row
 */
function findTurnEnd({ code_hash: code, is_opened: isOpened, attempts, expires_at, last_seen_at }) {
  if (code === null) return 0;
  if (isOpened === 1) return Math.min(expires_at, last_seen_at + LIMITS.turnSilenceMs);
  // One that may never have reached Claude is tried again at `retry_at`.
  return attempts > 0 ? 0 : expires_at;
}

/**
 * The links with something unread, and when each may start. One that waits for a person isn't here.
 * @param {Context} context
 * @returns {{ linkId: string, personId: string, dueAt: number, attempts: number }[]} The first one first.
 */
function listDueStarts(context) {
  return context.sql
    .exec(
      `SELECT link_answering.*, owner_id, code_hash, is_opened, last_seen_at, expires_at
       FROM link_answering JOIN links ON links.id = link_answering.link_id
         LEFT JOIN link_turns ON link_turns.link_id = links.id
       WHERE starts_alone < ?
         AND EXISTS (SELECT 1 FROM wake_settings WHERE person_id = owner_id)
         AND NOT EXISTS (SELECT 1 FROM guard_failures WHERE person_id = owner_id)
         AND EXISTS (SELECT 1 FROM link_messages
           WHERE link_id = links.id AND direction = 'in' AND number > read_to)`,
      LINK_LIMITS.startsAlone,
    )
    .toArray()
    .filter(({ link_id: linkId }) => findOpenLink(context, linkId)?.isPaused === false)
    .map((row) => ({
      linkId: row.link_id,
      personId: row.owner_id,
      attempts: row.attempts,
      dueAt: Math.max(
        context.now,
        row.retry_at,
        findTurnEnd(row),
        findHold(context, row.owner_id)?.until ?? 0,
        findLimitEnd(context, row.link_id),
      ),
    }))
    .sort((one, other) => one.dueAt - other.dueAt);
}

/**
 * When something is next to do for a link's background Claude, or null.
 * @param {Context} context
 * @returns {number | null}
 */
export function findNextLinkStart(context) {
  const [{ ends }] = context.sql.exec("SELECT MIN(expires_at) AS ends FROM link_turns").toArray();
  const next = Math.min(ends ?? Infinity, listDueStarts(context)[0]?.dueAt ?? Infinity);
  return next === Infinity ? null : next;
}

/**
 * Whose background Claudes could start now.
 * @param {Context} context
 * @returns {string[]}
 */
export const listDueOwners = (context) => [
  ...new Set(
    listDueStarts(context)
      .filter(({ dueAt }) => dueAt <= context.now)
      .map(({ personId }) => personId),
  ),
];

/**
 * Leaves starts for later, when what they need outside the database can't be read.
 * @param {Context} context
 * @param {string} [personId] Everyone's, unless given.
 */
export function postponeLinkStarts({ sql, now }, personId) {
  sql.exec(
    `UPDATE link_answering SET retry_at = MAX(retry_at, ?1)
     WHERE link_id IN (SELECT id FROM links WHERE ?2 IS NULL OR owner_id = ?2)`,
    now + LINK_LIMITS.startRetryMs,
    personId ?? null,
  );
}

/**
 * Takes the starts that are due, each with a one-time code for a new chat. It has to run in a
 * transaction.
 * @param {Context} context
 * @param {Map<string, string | null>} instructions The version that each owner's Claude will get, which
 *   was just read. Whoever isn't here waits.
 * @returns {LinkStart[]}
 */
export function claimLinkStarts(context, instructions) {
  const { sql, now } = context;
  /** @type {LinkStart[]} */
  const claimed = [];
  for (const { linkId, personId } of listDueStarts(context)) {
    // Each start before this one may have used up a limit.
    const due = listDueStarts(context).find((one) => one.linkId === linkId);
    const version = instructions.get(personId);
    if (due === undefined || due.dueAt > now || version === undefined) continue;
    if (version !== findInstructionsVersion(context, personId)) continue;
    if (due.attempts >= LIMITS.maxWakeupAttempts) {
      holdStart(context, { linkId, personId }, "broken");
      continue;
    }
    const settings = /** @type {{ fireUrl: string, sealedKey: string }} */ (
      readWakeSettings(context, personId)
    );
    const { confirmation } = /** @type {import("./links.js").OpenLink} */ (
      findOpenLink(context, linkId)
    );
    const turnCode = createSecret();
    // Counted before it's sent, so failed and repeated attempts can't pass a limit.
    countWakeup(context, personId);
    recordOnLink(context, linkId, "server", START);
    const [{ read_to: readTo }] = sql
      .exec(
        `UPDATE link_answering SET attempts = attempts + 1, retry_at = ?,
           starts_alone = starts_alone + 1 WHERE link_id = ? RETURNING read_to`,
        now + LIMITS.deliveryLeaseMs * 2 ** due.attempts,
        linkId,
      )
      .toArray();
    // The code of the chat before stops working here.
    sql.exec(
      `INSERT OR REPLACE INTO link_turns (link_id, person_id, code_hash, confirmation,
         instructions_key_id, read_from, is_opened, has_answered, empty_waits, sent_hashes,
         last_seen_at, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0, 0, '[]', ?, ?)`,
      linkId,
      personId,
      hashSecret(turnCode),
      confirmation,
      version,
      readTo,
      now,
      now + LIMITS.turnStartMs,
    );
    claimed.push({ linkId, personId, ...settings, turnCode });
  }
  return claimed;
}

/**
 * @param {Context} context
 * @param {string} personId
 * @returns {string | null} Null when there are none.
 */
export const findInstructionsVersion = ({ sql }, personId) =>
  sql.exec("SELECT key_id FROM instructions WHERE person_id = ?", personId).toArray()[0]?.key_id ??
  null;

/**
 * Saves what came of a start, unless another has taken its place.
 * @param {Context} context
 * @param {LinkStart} start
 * @param {import("../delivery.js").WakeResult} result
 */
export function recordLinkStartResult(context, { linkId, personId, turnCode }, result) {
  const { sql } = context;
  const [turn] = sql
    .exec(
      "SELECT is_opened FROM link_turns WHERE link_id = ? AND code_hash = ?",
      linkId,
      hashSecret(turnCode),
    )
    .toArray();
  // A chat that has opened its turn did start, whatever Claude answered. An unclear start is tried again.
  if (turn === undefined || turn.is_opened === 1 || result === "unclear") return;
  if (result === "sent") {
    sql.exec("UPDATE link_answering SET attempts = 0, retry_at = 0 WHERE link_id = ?", linkId);
  } else if (result === "refused") {
    holdStart(context, { linkId, personId }, "broken");
  } else {
    holdStart(context, { linkId, personId }, "resting", result.retryAfterMs);
  }
}

/**
 * Leaves the owner's task alone for a while. The message stays unread, so its start comes after that.
 * @param {Context} context
 * @param {{ linkId: string, personId: string }} start
 * @param {"resting" | "broken"} reason
 * @param {number | null} [retryAfterMs]
 */
function holdStart(context, { linkId, personId }, reason, retryAfterMs) {
  endLinkTurn(context, linkId);
  if (reason === "broken") saveTaskStatus(context, personId, "refused");
  holdTask(context, personId, reason, retryAfterMs);
}

/**
 * Ends the turns whose time is up. One that never opened, or broke off before it answered, tells
 * something about its owner's task, as with conversations.
 * @param {Context} context
 */
export function endOldLinkTurns(context) {
  const expired = context.sql
    .exec(
      `SELECT link_turns.*, attempts FROM link_turns JOIN link_answering USING (link_id)
       WHERE expires_at <= ?`,
      context.now,
    )
    .toArray();
  for (const turn of expired) {
    const { link_id: linkId, person_id: personId, is_opened: isOpened } = turn;
    if (turn.has_answered === 1 || (isOpened === 0 && turn.attempts > 0)) {
      context.sql.exec("DELETE FROM link_turns WHERE link_id = ?", linkId);
      continue;
    }
    endLinkTurn(context, linkId);
    const hasWorked = isOpened === 1 || readTaskStatus(context, personId)?.status === "works";
    if (!hasWorked) saveTaskStatus(context, personId, "unanswered");
    holdTask(context, personId, hasWorked ? "resting" : "broken");
  }
}
