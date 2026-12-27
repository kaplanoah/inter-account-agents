import { RuleError } from "./rule-error.js";

// Characters a reader can't see can carry instructions only a Claude would notice: control and
// text-direction characters, zero-width marks, and Unicode tags.
const HIDDEN_CHARACTERS = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

// Line breaks and tabs, and the two marks that emoji are built with.
const ALLOWED_CHARACTERS = new Set(["\n", "\t", "\u200D", "\uFE0F"]);

/** @param {string} text */
function hasHiddenCharacters(text) {
  return (text.match(HIDDEN_CHARACTERS) ?? []).some((found) => !ALLOWED_CHARACTERS.has(found));
}

/**
 * @param {string} name
 * @param {string} problem
 */
const refuseText = (name, problem) =>
  new RuleError("bad_text", `The ${name} ${problem}.`, "Correct it and send it again.");

/**
 * Text checked to be plain, visible, and no longer than allowed.
 * @param {unknown} value
 * @param {{ name: string, maxLength: number, isOptional?: boolean, isOneLine?: boolean }} rule
 */
export function checkPlainText(value, { name, maxLength, isOptional = false, isOneLine = false }) {
  if (value === undefined && isOptional) return "";
  if (typeof value !== "string") throw refuseText(name, "must be text");
  const text = value.replace(/\r\n?/g, "\n").trim().normalize("NFC");
  if (text === "" && !isOptional) throw refuseText(name, "is empty");
  if (text.length > maxLength) {
    throw new RuleError(
      "too_long",
      `The ${name} is ${text.length} characters long.`,
      `Shorten it to ${maxLength} or fewer, and send it again.`,
    );
  }
  if (hasHiddenCharacters(text)) {
    throw new RuleError(
      "hidden_characters",
      `The ${name} holds invisible or control characters.`,
      "Send it again as plain text without them.",
    );
  }
  if (isOneLine && text.includes("\n")) {
    throw refuseText(name, "must fit on one line");
  }
  return text;
}

/**
 * @param {unknown} value
 * @param {{ name: string, min: number, max: number, fallback: number }} rule
 */
export function checkWholeNumber(value, { name, min, max, fallback }) {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new RuleError(
      "bad_number",
      `The ${name} must be a whole number from ${min} to ${max}.`,
      "Pick one in that range, and send it again.",
    );
  }
  return value;
}
