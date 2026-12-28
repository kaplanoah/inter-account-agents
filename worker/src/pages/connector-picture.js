import { CONNECTORS_EXAMPLE } from "../setup-steps.js";
import { html } from "./html.js";

/**
 * The picture of what each connector is for: you talk with your Claude through the first, and it
 * talks with your friend's Claude through the second. Its colors are in the stylesheet, so they
 * follow the page into the dark.
 */

const ICON_MIDDLE = 30;
const TEXT_LEFT = 66;
const LINE_HEIGHT = 18;

/** @param {number} y */
const drawPerson = (y) =>
  html`<circle cx="${ICON_MIDDLE}" cy="${y - 9}" r="8" />
    <path d="M${ICON_MIDDLE - 15} ${y + 18}a15 14 0 0 1 30 0" />`;

/** @typedef {"filled" | "outlined"} Style Your own Claude is filled, and your friend's isn't. */

/**
 * @param {number} x
 * @param {number} y
 * @param {Style} style
 */
const drawChat = (x, y, style) =>
  html`<path
      class="${style}"
      d="M${x - 14} ${y - 18}h28a6 6 0 0 1 6 6v18a6 6 0 0 1-6 6h-16l-9 8v-8h-3a6 6 0 0 1-6-6v-18a6 6 0 0 1 6-6z"
    />
    <path class="dots" d="M${x - 7} ${y - 3}h0M${x} ${y - 3}h0M${x + 7} ${y - 3}h0" />`;

/**
 * Someone's Claude: several chats on top of each other, the front one last.
 * @param {number} y
 * @param {Style} style
 */
const drawChats = (y, style) =>
  [6, 0, -6].map((offset) => drawChat(ICON_MIDDLE + offset, y - offset, style));

/**
 * @param {number} from
 * @param {number} to
 * @param {number} number Which connector it is.
 */
const drawConnector = (from, to, number) => {
  const middle = (from + to) / 2;
  return html`<path
      d="M${ICON_MIDDLE} ${from}V${to}M${ICON_MIDDLE - 5} ${from + 5}l5-5 5 5M${ICON_MIDDLE - 5} ${to - 5}l5 5 5-5"
    />
    <circle class="solid" cx="${ICON_MIDDLE}" cy="${middle}" r="14" />
    <text class="number" x="${ICON_MIDDLE}" y="${middle + 6}">${number}</text>`;
};

/**
 * @param {number} y
 * @param {string} name
 */
const writeName = (y, name) =>
  html`<text class="name" x="${TEXT_LEFT}" y="${y + 4}">${name}</text>`;

/**
 * @param {number} middle
 * @param {readonly string[]} lines
 */
const writeWords = (middle, lines) => {
  const height = (lines.length + 1) * LINE_HEIGHT;
  const top = middle - height / 2;
  return html`<rect
      class="words"
      x="${TEXT_LEFT}"
      y="${top}"
      width="196"
      height="${height}"
      rx="8"
    />
    ${lines.map(
      (line, index) =>
        html`<text x="${TEXT_LEFT + 14}" y="${top + 23 + index * LINE_HEIGHT}">${line}</text>`,
    )}`;
};

const { friend, request, question } = CONNECTORS_EXAMPLE;

const DESCRIPTION = `You tell your Claude: ${request.join(" ")}. That uses the first connector. Your Claude asks ${friend}'s Claude: ${question.join(" ")} That uses the second connector.`;

export const CONNECTOR_PICTURE = html`<svg
  class="picture"
  viewBox="0 0 264 364"
  role="img"
  aria-label="${DESCRIPTION}"
>
  ${drawPerson(30)} ${writeName(30, "You")} ${drawConnector(59, 139, 1)}
  ${writeWords(99, quote(request))} ${drawChats(177, "filled")} ${writeName(175, "Your Claude")}
  ${drawConnector(212, 292, 2)} ${writeWords(252, quote(question))} ${drawChats(330, "outlined")}
  ${writeName(328, `${friend}'s Claude`)}
</svg>`;

/**
 * @param {readonly string[]} lines
 * @returns {string[]}
 */
function quote(lines) {
  return `"${lines.join("\n")}"`.split("\n");
}
