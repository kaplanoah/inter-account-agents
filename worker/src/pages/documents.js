import { REPOSITORY } from "../repository.js";
import { html } from "./html.js";

/**
 * The text of docs/privacy.md and docs/security.md. The website, the page for agents and the
 * repository all show these same files, so they can't disagree.
 * @typedef {{ privacy: string, security: string }} Documents
 *
 * @typedef {{ kind: "heading", level: number, text: string }} Heading
 * @typedef {{ kind: "paragraph", text: string }} Paragraph
 * @typedef {{ kind: "list", isNumbered: boolean, items: string[] }} List
 * @typedef {{ kind: "table", header: string[], rows: string[][] }} Table
 * @typedef {Heading | Paragraph | List | Table} Block
 */

const HEADING = /^(#{1,3}) (.+)$/;
const LIST_ITEM = /^(-|\d+\.) (.+)$/;
const TABLE_RULE = /^\|( -+ \|)+$/;
const STYLED_TEXT =
  /\*\*(?<bold>[^*`[\]]+)\*\*|`(?<code>[^`]+)`|\[(?<label>[^*`[\]]+)\]\((?<target>[^()\s]+)\)/g;
const UNREAD_MARKUP = /[*`[\]<>|_\\]/;
const DOCUMENT_FOLDER = "docs/";
const PAGES = new Map([
  ["docs/privacy.md", "/privacy"],
  ["docs/security.md", "/security"],
]);

/** Says which text can't be shown, so a test catches it before anyone sees a page with stray marks. */
const makeMarkupError = (/** @type {string} */ text) =>
  new Error(`documents.js can't show this Markdown: ${text}`);

/** @param {string} line */
const readTableRow = (line) => line.slice(2, -2).split(" | ");

/**
 * @param {string} chunk Lines with no blank line between them.
 * @returns {Block}
 */
function readBlock(chunk) {
  const lines = chunk.split("\n");
  const heading = HEADING.exec(chunk);
  if (heading !== null) return { kind: "heading", level: heading[1].length, text: heading[2] };
  if (lines.length > 2 && TABLE_RULE.test(lines[1])) {
    const [header, , ...rows] = lines;
    return { kind: "table", header: readTableRow(header), rows: rows.map(readTableRow) };
  }
  const items = lines.map((line) => LIST_ITEM.exec(line));
  if (items.every((item) => item !== null)) {
    const isNumbered = items[0][1] !== "-";
    return { kind: "list", isNumbered, items: items.map((item) => item[2]) };
  }
  if (lines.length > 1) throw makeMarkupError(chunk);
  return { kind: "paragraph", text: chunk };
}

/**
 * Reads the small part of Markdown the documents use, and refuses the rest.
 * @param {string} markdown
 * @returns {{ title: string, blocks: Block[] }}
 */
export function readDocument(markdown) {
  const [title, ...blocks] = markdown
    .trim()
    .split(/\n{2,}/)
    .map(readBlock);
  if (title.kind !== "heading" || title.level !== 1) throw makeMarkupError("a missing title");
  return { title: title.text, blocks };
}

/**
 * Where a link in a document leads from outside the repository: to the same version of the file
 * that the server runs, or to the main branch when it names no public commit.
 * @param {string} target
 * @param {string} version
 */
function resolveLink(target, version) {
  if (target.startsWith("https://")) return target;
  if (target.includes(":")) throw makeMarkupError(target);
  const { pathname, hash } = new URL(target, `https://repository.invalid/${DOCUMENT_FOLDER}`);
  return `${REPOSITORY}/blob/${version}${pathname}${hash}`;
}

/**
 * @param {string} target
 * @param {string} version
 */
function resolvePageLink(target, version) {
  return PAGES.get(DOCUMENT_FOLDER + target) ?? resolveLink(target, version);
}

/** @param {string} text */
function checkPlain(text) {
  if (UNREAD_MARKUP.test(text)) throw makeMarkupError(text);
  return text;
}

/**
 * @param {string} text
 * @param {string} version
 */
function writeStyledText(text, version) {
  const parts = [];
  let end = 0;
  for (const match of text.matchAll(STYLED_TEXT)) {
    const { bold, code, label, target } = match.groups ?? {};
    parts.push(checkPlain(text.slice(end, match.index)));
    if (bold !== undefined) parts.push(html`<strong>${bold}</strong>`);
    else if (code !== undefined) parts.push(html`<code>${code}</code>`);
    else parts.push(html`<a href="${resolvePageLink(target, version)}">${label}</a>`);
    end = match.index + match[0].length;
  }
  parts.push(checkPlain(text.slice(end)));
  return parts;
}

/**
 * @param {Block} block
 * @param {string} version
 */
function writeBlock(block, version) {
  const write = (/** @type {string} */ text) => writeStyledText(text, version);
  switch (block.kind) {
    case "heading":
      return block.level === 2
        ? html`<h2>${write(block.text)}</h2>`
        : html`<h3>${write(block.text)}</h3>`;
    case "paragraph":
      return html`<p>${write(block.text)}</p>`;
    case "list": {
      const items = block.items.map((item) => html`<li>${write(item)}</li>`);
      return block.isNumbered
        ? html`<ol>
            ${items}
          </ol>`
        : html`<ul>
            ${items}
          </ul>`;
    }
    case "table":
      return html`<table>
        <thead>
          <tr>
            ${block.header.map((cell) => html`<th scope="col">${write(cell)}</th>`)}
          </tr>
        </thead>
        <tbody>
          ${block.rows.map(
            (row) =>
              html`<tr>
                ${row.map((cell) => html`<td>${write(cell)}</td>`)}
              </tr>`,
          )}
        </tbody>
      </table>`;
  }
}

/**
 * @param {Block[]} blocks
 * @param {string} version
 */
export const writeDocument = (blocks, version) =>
  html`${blocks.map((block) => writeBlock(block, version))}`;

/**
 * The document as plain text inside a longer page: headings one level down, and links that work
 * from anywhere.
 * @param {string} markdown
 * @param {string} version
 */
export const quoteDocument = (markdown, version) =>
  markdown
    .trim()
    .replace(/^#/gm, "##")
    .replace(/\]\(([^()\s]+)\)/g, (_link, target) => `](${resolveLink(target, version)})`);
