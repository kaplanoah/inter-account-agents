import { findHold } from "../core/holds.js";
import { LINK_LIMITS } from "./link-limits.js";
import { recordOnLink } from "./link-log.js";
import { endLinkTurn } from "./link-turns.js";

/**
 * Whether the owner's background Claude answers a linked system. It's off until the owner turns it on.
 * @typedef {import("../core/log.js").Context} Context
 */

/** The newest message on a link, or 0. */
const NEWEST = "SELECT COALESCE(MAX(number), 0) FROM link_messages WHERE link_id = ?1";

/**
 * What the owner's background Claude does on a link. `needs_owner` means that it stopped until they look:
 * after answering many times by itself, or when it couldn't be started.
 * @typedef {{ is: "off" | "on" | "needs_owner" | "no_instructions_read" | "no_task" | "unlocked" | "resting" | "broken", hasInstructions: boolean }} Answering
 * @param {Context} context
 * @param {{ linkId: string, ownerId: string }} link
 * @param {{ areInstructionsReadable: boolean }} known
 * @returns {Answering}
 */
export function describeAnswering(context, { linkId, ownerId }, { areInstructionsReadable }) {
  const { sql } = context;
  const has = (/** @type {string} */ table) =>
    sql.exec(`SELECT 1 FROM ${table} WHERE person_id = ?`, ownerId).toArray().length > 0;
  const hasInstructions = has("instructions");
  const [row] = sql.exec("SELECT * FROM link_answering WHERE link_id = ?", linkId).toArray();
  const hold = findHold(context, ownerId)?.reason;
  /** @returns {Answering["is"]} */
  const describe = () => {
    if (row === undefined) return "off";
    if (!has("wake_settings")) return "no_task";
    if (has("guard_failures")) return "unlocked";
    if (!areInstructionsReadable) return "no_instructions_read";
    if (row.starts_alone >= LINK_LIMITS.startsAlone) return "needs_owner";
    return hold === "resting" || hold === "broken" ? hold : "on";
  };
  return { is: describe(), hasInstructions };
}

/**
 * Turns it on, or lets it go on after it stopped to wait for its owner. Messages from before it was on
 * start nothing.
 * @param {Context} context
 * @param {string} linkId
 */
export function letClaudeAnswer(context, linkId) {
  context.sql.exec(
    `INSERT INTO link_answering (link_id, started_at, read_to, starts_alone, attempts, retry_at)
     VALUES (?1, ?2, (${NEWEST}), 0, 0, 0)
     ON CONFLICT (link_id) DO UPDATE SET starts_alone = 0`,
    linkId,
    context.now,
  );
  recordOnLink(context, linkId, "page", "let_answer");
}

/**
 * @param {Context} context
 * @param {string} linkId
 */
export function stopAnswering(context, linkId) {
  endLinkTurn(context, linkId);
  context.sql.exec("DELETE FROM link_answering WHERE link_id = ?", linkId);
  recordOnLink(context, linkId, "page", "stop_answering");
}

/**
 * Notes that the owner wrote on the link. That answers what came before, so nothing starts for it.
 * @param {Context} context
 * @param {string} linkId
 */
export function noteOwnerWrote({ sql }, linkId) {
  sql.exec("DELETE FROM link_turns WHERE link_id = ? AND is_opened = 0", linkId);
  // Or an open chat that is cut short later would give back what the owner has answered.
  sql.exec(`UPDATE link_turns SET read_from = (${NEWEST}) WHERE link_id = ?1`, linkId);
  // The next chat reads what they wrote, so what it last asked them is settled.
  sql.exec("DELETE FROM link_reports WHERE link_id = ?", linkId);
  sql.exec(
    `UPDATE link_answering SET read_to = (${NEWEST}), starts_alone = 0, attempts = 0, retry_at = 0
     WHERE link_id = ?1`,
    linkId,
  );
}
