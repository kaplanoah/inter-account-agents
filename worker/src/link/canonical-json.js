// Deeper than any message needs, and shallow enough that nobody can use up the stack.
const MAX_DEPTH = 16;

/**
 * JSON written the one way both sides agree on, so that both sign and check the same bytes
 * (JSON Canonicalization Scheme, RFC 8785). JavaScript already writes numbers and text as the
 * scheme asks, and sorts names the way it asks.
 * @param {unknown} value What `JSON.parse` gives. Anything that JSON can't hold is refused.
 * @returns {string}
 */
export const writeCanonicalJson = (value) => writeValue(value, 0);

/**
 * @param {unknown} value
 * @param {number} depth
 * @returns {string}
 */
function writeValue(value, depth) {
  if (depth > MAX_DEPTH) throw new TypeError("The JSON is nested too deeply.");
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") return writeNumber(value);
  if (typeof value === "string") return writeText(value);
  if (Array.isArray(value)) {
    return `[${Array.from(value, (item) => writeValue(item, depth + 1)).join(",")}]`;
  }
  if (typeof value === "object") {
    const members = Object.entries(value).sort(([one], [other]) => (one < other ? -1 : 1));
    return `{${members.map(([name, item]) => `${writeText(name)}:${writeValue(item, depth + 1)}`).join(",")}}`;
  }
  throw new TypeError("JSON can't hold that value.");
}

/** @param {number} value */
function writeNumber(value) {
  if (!Number.isFinite(value)) throw new TypeError("JSON can't hold that number.");
  return JSON.stringify(value);
}

/** @param {string} text */
function writeText(text) {
  if (!text.isWellFormed()) throw new TypeError("The text holds half of a character.");
  return JSON.stringify(text);
}
