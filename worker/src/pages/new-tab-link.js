import { html } from "./html.js";

/** The stylesheet gives its size and the thickness of its lines, which follow the text beside it. */
const NEW_TAB_ICON = html`<svg
  class="new-tab"
  viewBox="0 0 16 16"
  role="img"
  aria-label="(opens in a new tab)"
>
  <path
    d="M9.500 1H15V6.500M15 1L7.500 8.500M12.500 9.500V15H1V3.500H6.500"
    fill="none"
    stroke="currentColor"
    stroke-linejoin="round"
  />
</svg>`;

/**
 * A link to another website, such as Claude's. It opens in a new tab, so the page that says what to
 * do next stays open, and says so to everyone. There is no space before the icon, because the
 * underline would run on under it.
 * @param {string} address
 * @param {string} label
 * @param {"" | "button" | "button quiet"} [style]
 */
export const writeNewTabLink = (address, label, style = "") =>
  html`<a class="${style}" href="${address}" target="_blank" rel="noopener"
    >${label}${NEW_TAB_ICON}</a
  >`;
