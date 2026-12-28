import { html } from "./html.js";

/**
 * Text that people copy, which looks different from code they only read. The website's script puts a
 * copy button in it.
 * @param {string} label What it is, and where it goes.
 * @param {unknown} text
 */
export const writeCopyText = (label, text) =>
  html`<p class="copy-label">${label}</p>
    <div class="copy">${text}</div>`;

/**
 * A command for a terminal, whose line breaks matter.
 * @param {string} label
 * @param {unknown} command
 */
export const writeCopyCommand = (label, command) =>
  html`<p class="copy-label">${label}</p>
    <code class="copy lines">${command}</code>`;
