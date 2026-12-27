import { html } from "./html.js";

/**
 * Text that people copy, which looks different from code they only read. One click selects all of
 * it, because only the setup page has a script, which adds a copy button.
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

/** Goes once under the texts it is about. */
export const COPY_HINT = html`<p class="muted">
  Click it to select all of it, then copy. On a phone, press and hold it.
</p>`;
