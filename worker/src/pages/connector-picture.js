import { CONNECTORS_PICTURE } from "../setup-steps.js";
import { html } from "./html.js";

/**
 * The picture of how the two connectors work, in four layers: you, your Claude, the server, and
 * someone else's Claude. An arrow points away from whoever starts something. The first connector's
 * goes one way, because it only acts when you ask. The second one's goes both ways, because each
 * side can start there. Your chats and files are between the two: open to the first, and
 * behind a bar with a lock for the second.
 * The colors are in the stylesheet, so they follow the page into the dark.
 */

const WIDTH = 540;
const CENTER = WIDTH / 2;
const BOX = { width: 172, top: 140, height: 222 };
const FIRST = { box: 68, center: 154 };
const SECOND = { box: 356, center: 442 };
/** The middle of the boxes, from top to bottom. */
const HALFWAY = BOX.top + BOX.height / 2;
/** The middle of your chats and files, and the bar that keeps the second connector out. */
const MIDDLE = 289;
const BAR = 340;
/** Where the layer of your Claude ends, so the ones below follow it. */
const END = BOX.top + BOX.height;
const LINE = 19;

/**
 * Someone's Claude: several chats on top of each other, the front one last.
 * @param {number} x
 * @param {number} y
 * @param {"filled" | "outlined"} style Someone else's Claude is filled, and your own isn't.
 */
const drawClaude = (x, y, style) =>
  html`<g transform="translate(${x} ${y})">
    ${[8, 4, 0].map(
      (offset) =>
        html`<path
            class="${style}"
            d="M${4 + offset} ${8 - offset}h15a4 4 0 0 1 4 4v9a4 4 0 0 1-4 4h-8l-5 5v-5h-2a4 4 0 0 1-4-4v-9a4 4 0 0 1 4-4z"
          />
          <path
            class="lines"
            d="M${5 + offset} ${14 - offset}h13M${5 + offset} ${19 - offset}h8"
          />`,
    )}
  </g>`;

/**
 * A layer of the picture, across its whole width.
 * @param {number} y
 * @param {number} height
 */
const drawLayer = (y, height) =>
  html`<rect class="tint" x="4" y="${y}" width="${WIDTH - 8}" height="${height}" rx="12" />`;

/**
 * Lines of text under each other.
 * @param {number} x
 * @param {number} y
 * @param {string[]} lines
 * @param {string} [style]
 */
const writeLines = (x, y, lines, style = "") =>
  html`<g class="${style}">
    ${lines.map((line, index) => html`<text x="${x}" y="${y + index * LINE}">${line}</text>`)}
  </g>`;

/**
 * An arrow between two layers, 64 long, with a head at each end that it points to.
 * @param {number} x
 * @param {number} top
 * @param {{ up?: boolean }} [heads] It always points down.
 */
const drawArrow = (x, top, { up = false } = {}) =>
  html`<path class="shaft" d="M${x} ${top + (up ? 10 : 0)}v${up ? 44 : 54}" />
    <path class="solid" d="M${x} ${top + 63}l-8-11h16z" />
    ${up ? html`<path class="solid" d="M${x} ${top + 1}l-8 11h16z" />` : ""}`;

/**
 * A message in a connector's box.
 * @param {number} box
 * @param {number} y
 * @param {number} width
 * @param {string[]} lines
 * @param {"yours" | "outlined" | "dark"} style You write in gray, your Claude in white, and someone else's in black.
 */
const drawMessage = (box, y, width, lines, style) =>
  html`<g class="${style}">
    <rect x="${box}" y="${y}" width="${width}" height="${14 + LINE * lines.length}" rx="10" />
    ${writeLines(box + 11, y + 22, lines)}
  </g>`;

/**
 * A connector's box: its number and its name.
 * @param {{ box: number }} place
 * @param {number} number
 * @param {{ name: string[] }} connector
 */
const drawConnector = ({ box }, number, { name }) =>
  html`<rect
      class="box"
      x="${box}"
      y="${BOX.top}"
      width="${BOX.width}"
      height="${BOX.height}"
      rx="10"
    />
    <circle class="solid" cx="${box + 23}" cy="${BOX.top + 26}" r="11" />
    <text class="number" x="${box + 23}" y="${BOX.top + 31.5}">${number}</text>
    ${writeLines(box + 40, BOX.top + 22, name, "strong")}`;

/** @param {number} x @param {number} y */
const drawChat = (x, y) =>
  html`<path
      class="outlined"
      d="M${x + 4} ${y}h18a4 4 0 0 1 4 4v11a4 4 0 0 1-4 4h-10l-6 6v-6h-2a4 4 0 0 1-4-4v-11a4 4 0 0 1 4-4z"
    />
    <path d="M${x + 6} ${y + 7}h14M${x + 6} ${y + 12.5}h8" />`;
/** @param {number} x @param {number} y */
const drawFile = (x, y) =>
  html`<path class="outlined" d="M${x} ${y}h12l7 7v18h-19zM${x + 12} ${y}v7h7" />
    <path d="M${x + 5} ${y + 13}h9M${x + 5} ${y + 18.5}h6" />`;
/** @param {number} x */
const drawLock = (x) =>
  html`<path d="M${x - 5} ${HALFWAY - 2}v-4a5 5 0 0 1 10 0v4" />
    <rect class="solid" x="${x - 8}" y="${HALFWAY - 2}" width="16" height="13" rx="2.500" />`;

/** The first connector's way in. @param {number} y */
const drawAccess = (y) => html`<path d="M246 ${y}h20M261 ${y - 5}l5 5-5 5" />`;

const { you, yourClaude, chats, files, server, theirClaude, first, second, description } =
  CONNECTORS_PICTURE;

export const CONNECTOR_PICTURE = html`<svg
  class="picture"
  viewBox="0 0 ${WIDTH} ${END + 268}"
  role="img"
  aria-label="${description}"
>
  ${drawLayer(4, 48)}
  <circle cx="${CENTER - 18}" cy="20" r="6.500" />
  <path d="M${CENTER - 29.5} 41a11.500 11.500 0 0 1 23 0" />
  <text class="strong" x="${CENTER + 5}" y="33.500">${you}</text>

  ${drawArrow(FIRST.center, 60)} ${writeLines(FIRST.center - 13, 97, [first.withYou], "end")}
  ${drawArrow(SECOND.center, 60, { up: true })}
  ${writeLines(SECOND.center + 13, 97, [second.withYou])} ${drawLayer(132, BOX.height + 16)}
  ${drawClaude(21, HALFWAY - 37, "outlined")}
  ${writeLines(36, HALFWAY + 15, yourClaude, "strong middle")} ${drawConnector(FIRST, 1, first)}
  ${drawMessage(FIRST.box + 12, BOX.top + 60, 140, first.request, "yours")}
  ${drawConnector(SECOND, 2, second)}
  ${drawMessage(SECOND.box + 12, BOX.top + 60, 140, second.question, "outlined")}
  ${drawMessage(SECOND.box + 40, BOX.top + 139, 122, second.answer, "dark")}
  ${drawChat(MIDDLE - 13, HALFWAY - 73)}
  <text class="middle" x="${MIDDLE}" y="${HALFWAY - 26}">${chats}</text>
  ${drawFile(MIDDLE - 9.5, HALFWAY + 20)}
  <text class="middle" x="${MIDDLE}" y="${HALFWAY + 67}">${files}</text>
  ${drawAccess(HALFWAY - 62)} ${drawAccess(HALFWAY + 33)}
  <path class="bar" d="M${BAR} ${BOX.top + 6}V${HALFWAY - 22}M${BAR} ${HALFWAY + 22}V${END - 6}" />
  ${drawLock(BAR)} ${drawArrow(FIRST.center, END + 16)}
  ${writeLines(FIRST.center - 13, END + 53, [first.withServer], "end")}
  ${drawArrow(SECOND.center, END + 16, { up: true })}
  ${writeLines(SECOND.center + 13, END + 53, [second.withServer])} ${drawLayer(END + 88, 48)}
  <rect x="${CENTER - 52}" y="${END + 101}" width="26" height="10" rx="3" />
  <rect x="${CENTER - 52}" y="${END + 113}" width="26" height="10" rx="3" />
  <path d="M${CENTER - 46} ${END + 106}h0M${CENTER - 46} ${END + 118}h0" />
  <text class="strong" x="${CENTER - 16}" y="${END + 117.5}">${server}</text>

  ${drawArrow(CENTER, END + 144, { up: true })} ${drawLayer(END + 216, 48)}
  ${drawClaude(CENTER - 97, END + 225, "filled")}
  <text class="strong" x="${CENTER - 55}" y="${END + 245.5}">${theirClaude}</text>
</svg>`;
