import { CONNECTORS_EXAMPLE } from "../setup-steps.js";
import { html } from "./html.js";

/**
 * The picture of how the two connectors fit in: both join your Claude to this server, one from your
 * chats and one when it works on its own, and someone else's Claude is on the server's other side.
 * Its colors are in the stylesheet, so they follow the page into the dark.
 */

const ICON_MIDDLE = 36;
const TEXT_LEFT = 82;
/** How far each connector is from the middle, so both fit side by side. */
const CONNECTOR_OFFSET = 18;
const LINE_HEIGHT = 18;

/** @param {number} y */
const drawPerson = (y) =>
  html`<circle cx="${ICON_MIDDLE}" cy="${y - 9}" r="8" />
    <path d="M${ICON_MIDDLE - 15} ${y + 18}a15 14 0 0 1 30 0" />`;

/** @typedef {"filled" | "outlined"} Style Your own Claude is filled, and someone else's isn't. */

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
    <path class="lines" d="M${x - 11} ${y - 8}h22M${x - 11} ${y - 2}h14" />`;

/**
 * Someone's Claude: several chats on top of each other, the front one last.
 * @param {number} y
 * @param {Style} style
 */
const drawChats = (y, style) =>
  [6, 0, -6].map((offset) => drawChat(ICON_MIDDLE + offset, y - offset, style));

/** @param {number} y */
const drawServer = (y) =>
  [y - 17, y + 1].map(
    (top) =>
      html`<rect x="${ICON_MIDDLE - 20}" y="${top}" width="40" height="16" rx="4" />
        <path d="M${ICON_MIDDLE - 12} ${top + 8}h0M${ICON_MIDDLE - 2} ${top + 8}h14" />`,
  );

/**
 * @param {number} from
 * @param {number} to
 * @param {number} [x]
 */
const drawArrow = (from, to, x = ICON_MIDDLE) =>
  html`<path d="M${x} ${from}V${to}M${x - 5} ${from + 5}l5-5 5 5M${x - 5} ${to - 5}l5 5 5-5" />`;

/**
 * Both connectors, side by side, and who uses each.
 * @param {number} from
 * @param {number} to
 */
const drawConnectors = (from, to) => {
  const middle = (from + to) / 2;
  return [
    { number: 1, x: ICON_MIDDLE - CONNECTOR_OFFSET, y: middle - 6, use: "from your own chats" },
    {
      number: 2,
      x: ICON_MIDDLE + CONNECTOR_OFFSET,
      y: middle + 16,
      use: "when Claude is on its own",
    },
  ].map(
    ({ number, x, y, use }) =>
      html`${drawArrow(from, to, x)}
        <circle class="solid" cx="${x}" cy="${middle}" r="14" />
        <text class="number" x="${x}" y="${middle + 6}">${number}</text>
        <text x="${TEXT_LEFT}" y="${y}">${number}: ${use}</text>`,
  );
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
      width="190"
      height="${height}"
      rx="8"
    />
    ${lines.map(
      (line, index) =>
        html`<text x="${TEXT_LEFT + 14}" y="${top + 23 + index * LINE_HEIGHT}">${line}</text>`,
    )}`;
};

const { request, question } = CONNECTORS_EXAMPLE;

const DESCRIPTION = `You tell your Claude: ${request.join(" ")}. Your Claude reaches the Inter-Account Agents server through two connectors: the first from your own chats, and the second when Claude is on its own. Through the server, it asks someone else's Claude: ${question.join(" ")}`;

export const CONNECTOR_PICTURE = html`<svg
  class="picture"
  viewBox="0 0 272 484"
  role="img"
  aria-label="${DESCRIPTION}"
>
  ${drawPerson(30)} ${writeName(30, "You")} ${drawArrow(59, 139)} ${writeWords(99, quote(request))}
  ${drawChats(177, "filled")} ${writeName(175, "Your Claude")} ${drawConnectors(212, 292)}
  ${drawServer(322)} ${writeName(322, "Inter-Account Agents")} ${drawArrow(352, 412)}
  ${writeWords(382, quote(question))} ${drawChats(450, "outlined")}
  ${writeName(448, "Someone else's Claude")}
</svg>`;

/**
 * @param {readonly string[]} lines
 * @returns {string[]}
 */
function quote(lines) {
  return `"${lines.join("\n")}"`.split("\n");
}
