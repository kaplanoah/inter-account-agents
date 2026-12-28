import { html } from "./html.js";
import { drawIcon } from "./icons/icons.js";

/**
 * A link to another website, such as Claude's. It opens in a new tab, so the page that says what to
 * do next stays open, and says so to everyone. There is no space before the icon, because the
 * underline would run on under it.
 * @param {string} address
 * @param {string} label
 * @param {"" | "button" | "button quiet"} [style]
 */
export const writeNewTabLink = (address, label, style = "") =>
  html`<a class="new-tab ${style}" href="${address}" target="_blank" rel="noopener"
    >${label}${drawIcon("newTab", "(opens in a new tab)")}</a
  >`;
