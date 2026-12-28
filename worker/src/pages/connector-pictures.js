import { html } from "./html.js";

/**
 * The pictures of what each connector is for: who uses it, and which conversations it can see.
 * Their colors are in the stylesheet, so they follow the page into the dark.
 */

const MIDDLE = 42;
const LABEL_TOP = 98;
const LABEL_LINE = 16;
const CONVERSATION_GAP = 24;

/** @param {number} x */
const drawPerson = (x) =>
  html`<circle cx="${x}" cy="${MIDDLE - 7}" r="8" />
    <path d="M${x - 15} ${MIDDLE + 20}a15 14 0 0 1 30 0" />`;

/**
 * A speech bubble. Your own Claude's is filled, and your friend's isn't.
 * @param {number} x
 * @param {"filled" | "outlined"} style
 */
const drawClaude = (x, style) =>
  html`<path
      class="${style}"
      d="M${x - 14} ${MIDDLE - 16}h28a6 6 0 0 1 6 6v18a6 6 0 0 1-6 6h-16l-9 8v-8h-3a6 6 0 0 1-6-6v-18a6 6 0 0 1 6-6z"
    />
    <path
      class="dots"
      d="M${x - 7} ${MIDDLE - 1}h0M${x} ${MIDDLE - 1}h0M${x + 7} ${MIDDLE - 1}h0"
    />`;

/**
 * Three conversations, one above the other. Those out of reach are only dashed outlines.
 * @param {number} x
 * @param {boolean[]} canSee
 */
const drawConversations = (x, canSee) =>
  canSee.map((isOpen, index) => {
    const y = MIDDLE + (index - 1) * CONVERSATION_GAP;
    return html`<rect
        class="${isOpen ? "open" : "closed"}"
        x="${x - 34}"
        y="${y - 9}"
        width="68"
        height="18"
        rx="5"
      />
      ${isOpen && html`<path d="M${x - 24} ${y}h48" />`}`;
  });

/**
 * @param {number} from
 * @param {number} to
 */
const drawArrow = (from, to) =>
  html`<path
    d="M${from} ${MIDDLE}H${to}M${from + 5} ${MIDDLE - 5}l-5 5 5 5M${to - 5} ${MIDDLE - 5}l5 5-5 5"
  />`;

/**
 * @param {number} x
 * @param {string[]} lines
 */
const writeLabel = (x, lines) =>
  lines.map(
    (line, index) => html`<text x="${x}" y="${LABEL_TOP + index * LABEL_LINE}">${line}</text>`,
  );

/**
 * @param {string} description What it shows, for someone who can't see it.
 * @param {unknown[]} parts
 */
const drawPicture = (description, parts) =>
  html`<svg class="picture" viewBox="0 0 300 120" role="img" aria-label="${description}">
    ${parts}
  </svg>`;

export const CHAT_PICTURE = drawPicture(
  "You talk with your Claude, which can see all your conversations.",
  [
    drawPerson(36),
    drawArrow(62, 96),
    drawClaude(124, "filled"),
    drawArrow(152, 186),
    drawConversations(232, [true, true, true]),
    writeLabel(36, ["You"]),
    writeLabel(124, ["Your", "Claude"]),
    writeLabel(232, ["All your", "conversations"]),
  ],
);

export const BACKGROUND_PICTURE = drawPicture(
  "Claude, on its own, talks with your friend's Claude, and can see only that conversation.",
  [
    drawClaude(36, "filled"),
    drawArrow(64, 98),
    drawConversations(142, [false, true, false]),
    drawArrow(186, 220),
    drawClaude(250, "outlined"),
    writeLabel(36, ["Claude,", "on its own"]),
    writeLabel(142, ["Only this", "conversation"]),
    writeLabel(250, ["Your friend's", "Claude"]),
  ],
);
