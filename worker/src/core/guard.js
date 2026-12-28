import { randomBytes } from "node:crypto";
import { RuleError } from "./rule-error.js";
import { hashSecret } from "./secrets.js";

/**
 * What the guard in docs/background-guard.sh answers when it refuses a tool. A new version of the
 * guard gets new words, so a background Claude that still runs an old one is noticed.
 */
export const GUARD_REFUSAL =
  "This Claude may use only its own conversation tools. Guard version 3.";

/**
 * The file a background Claude is asked to open. It isn't there: the guard refuses it, and repeats
 * the value in its name.
 * @param {string} value
 */
export const writeCheckPath = (value) => `/lock-check/${value}`;

/**
 * What the guard answers when it is asked for that file.
 * @param {string} value
 */
export const writeCheckRefusal = (value) => `${GUARD_REFUSAL} Check ${value}.`;

/**
 * Starts a check with a value of its own, replacing an earlier one, so a Claude can't pass it with
 * words it remembers.
 * @param {import("./log.js").Context} context
 * @param {string} personId
 * @param {string} code The code of the turn or test the check is for.
 */
export function startCheck({ sql, now }, personId, code) {
  const value = randomBytes(16).toString("hex");
  sql.exec(
    `INSERT OR REPLACE INTO guard_checks (code_hash, person_id, value, started_at)
     VALUES (?, ?, ?, ?)`,
    hashSecret(code),
    personId,
    value,
    now,
  );
  return value;
}

/**
 * Whether the guard refused the tool a background Claude was asked to try. Each check counts once.
 * Its own word is all there is to go by, so this catches mistakes in someone's setup, and proves
 * nothing.
 * @param {import("./log.js").Context} context
 * @param {string} personId
 * @param {{ code: string, guardAnswer: string }} input The exact words it says the tool answered.
 */
export function passesCheck({ sql }, personId, { code, guardAnswer }) {
  const [check] = sql
    .exec(
      "DELETE FROM guard_checks WHERE code_hash = ? AND person_id = ? RETURNING value",
      hashSecret(code),
      personId,
    )
    .toArray();
  if (check === undefined) {
    throw new RuleError(
      "no_check",
      "There is no lock check to answer.",
      "Call open_turn with only the turn_code, do what it asks, and then send what happened.",
    );
  }
  return guardAnswer.includes(writeCheckRefusal(check.value));
}
