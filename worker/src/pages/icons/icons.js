import { html } from "../html.js";

/**
 * Drawings from Lucide (https://lucide.dev), whose license is beside this file: external-link and
 * rotate-cw. The copy button's script has its own, because it runs in the browser.
 */
const DRAWINGS = {
  newTab: "M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6",
  askAgain: "M21 12a9 9 0 1 1-9-9c2.52 0 4.93 1 6.74 2.74L21 8M21 3v5h-5",
};

/**
 * An icon beside text. The stylesheet makes its size and lines follow that text.
 * @param {keyof typeof DRAWINGS} name
 * @param {string} [meaning] What it tells someone who can't see it, if the text doesn't.
 */
export const drawIcon = (name, meaning) =>
  html`<svg
    class="icon"
    viewBox="0 0 24 24"
    ${meaning === undefined ? html`aria-hidden="true"` : html`role="img" aria-label="${meaning}"`}
  >
    <path d="${DRAWINGS[name]}" />
  </svg>`;
