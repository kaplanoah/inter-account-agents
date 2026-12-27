import { html } from "./html.js";

const MARKS = /\*\*(?<bold>[^*]+)\*\*|\[(?<label>[^\]]+)\]\((?<address>[^)]+)\)/g;
const JSON_PARTS =
  /(?<name>"(?:[^"\\]|\\.)*")(?=:)|(?<string>"(?:[^"\\]|\\.)*")|(?<literal>true|false|null|-?\d+)/g;
const COMMAND_PARTS =
  /(?<=^ *|\| )(?<command>[a-z]+)|(?<string>"[^"]*"|https:\/\/\S+)|(?<literal>\b[A-Z_]{2,}\b)/gm;

/**
 * Writes text as HTML, giving the parts a pattern finds to `writePart`. Everything stays escaped.
 * @param {string} text
 * @param {RegExp} pattern
 * @param {(groups: Record<string, string | undefined>) => unknown} writePart
 */
function writeParts(text, pattern, writePart) {
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    parts.push(text.slice(end, match.index), writePart(match.groups ?? {}));
    end = match.index + match[0].length;
  }
  return html`${[...parts, text.slice(end)]}`;
}

/**
 * @param {string} address
 * @param {string} label
 */
function writeLink(address, label) {
  // On a page of this server a path like //evil.example leads to another website.
  const isSafe = /^https:\/\/|^\/(?![/\\])/.test(address);
  if (!isSafe) throw new Error("A link leads to a page here, or to an https address.");
  return html`<a href="${address}">${label}</a>`;
}

/**
 * Writes the server's own text with its bold words and links, the only Markdown it uses.
 * @param {string} text
 */
export const writeMarkedText = (text) =>
  writeParts(text, MARKS, ({ bold, label = "", address = "" }) =>
    bold === undefined ? writeLink(address, label) : html`<strong>${bold}</strong>`,
  );

/** @param {RegExp} pattern Each group it names is a class in the stylesheet. */
const makeColorer = (pattern) => (/** @type {string} */ text) =>
  writeParts(text, pattern, (groups) =>
    Object.entries(groups).map(
      ([kind, part]) => part !== undefined && html`<span class="${kind}">${part}</span>`,
    ),
  );

export const colorJson = makeColorer(JSON_PARTS);
export const colorCommands = makeColorer(COMMAND_PARTS);
