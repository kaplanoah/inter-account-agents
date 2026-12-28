import { holdsKey } from "./key-shapes.js";
import { RuleError } from "./rule-error.js";

// Characters a reader can't see can carry instructions only a Claude would notice: control and
// text-direction characters, zero-width marks, Unicode tags, and the blank Braille pattern.
const HIDDEN_CHARACTERS =
  /[[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}\u2800]--[\n\t]]/v;

// Some emoji are built with invisible marks, which are fine there and nowhere else.
const EMOJI = /\p{RGI_Emoji}/gv;

/** @param {string} text */
const hasHiddenCharacters = (text) => HIDDEN_CHARACTERS.test(text.replace(EMOJI, " "));

// A scheme, a number address, or a name, a dot, and more letters, with any of the dots browsers accept in addresses.
const LINK = /:\/\/|[\p{L}\p{N}_-][.\u3002\uFF0E\uFF61][\p{L}\p{Nl}\p{No}-]{2,}|\d+(\.\d+){3}/u;

/** @param {string} text */
export const hasLink = (text) => LINK.test(text);

/**
 * @param {string} name
 * @param {string} problem
 */
const refuseText = (name, problem) =>
  new RuleError("bad_text", `The ${name} ${problem}.`, "Correct it and send it again.");

/**
 * Text checked to be plain, visible, no longer than allowed, and without a key someone left in it.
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
  if (holdsKey(text)) {
    throw new RuleError(
      "holds_key",
      `The ${name} holds what looks like a key or token, so it wasn't saved.`,
      "Take it out and send the rest again. If it's real, replace it where it came from, because it has already left there. If it's a made-up example, shorten it.",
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
