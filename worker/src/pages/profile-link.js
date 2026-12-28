import { html } from "./html.js";

/** @param {string} username */
export const writeProfileLink = (username) =>
  html`<a href="https://github.com/${username}">@${username}</a>`;
