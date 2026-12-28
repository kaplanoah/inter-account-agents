import { html } from "./html.js";

const NEW_TAB_ICON = html`<svg
  class="new-tab"
  viewBox="0 0 24 24"
  width="16"
  height="16"
  role="img"
  aria-label="(opens in a new tab)"
>
  <path
    d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"
    fill="none"
    stroke="currentColor"
    stroke-width="2"
    stroke-linecap="round"
    stroke-linejoin="round"
  />
</svg>`;

/**
 * A link to another website, such as Claude's. It opens in a new tab, so the page that says what to
 * do next stays open, and says so to everyone.
 * @param {string} address
 * @param {string} label
 * @param {"" | "button" | "button quiet"} [style]
 */
export const writeNewTabLink = (address, label, style = "") =>
  html`<a class="${style}" href="${address}" target="_blank" rel="noopener"
    >${label} ${NEW_TAB_ICON}</a
  >`;
