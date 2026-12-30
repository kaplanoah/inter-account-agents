/** @type {Record<string, string>} */
const ESCAPES = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** HTML that is already safe to place in a page. */
class SafeHtml {
  /** @param {string} text */
  constructor(text) {
    this.text = text;
  }
}

/**
 * Builds HTML with every value escaped, unless it is HTML this function already built.
 * @param {TemplateStringsArray} strings
 * @param {unknown[]} values
 */
export function html(strings, ...values) {
  return new SafeHtml(String.raw({ raw: strings }, ...values.map(renderValue)));
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function renderValue(value) {
  if (value instanceof SafeHtml) return value.text;
  if (Array.isArray(value)) return value.map(renderValue).join("");
  if (value === null || value === undefined || value === false) return "";
  return String(value).replace(/[&<>"']/g, (character) => ESCAPES[character]);
}

/**
 * Where the server gives out the website's fonts, so that no other company learns who visits.
 * Browsers keep them for a year, so a changed font needs a new address.
 */
export const FONT_PATHS = { text: "/figtree.woff2", code: "/commit-mono.woff2" };

/**
 * The website's icon: for browser tabs, for browsers that can't draw an SVG there, and for a phone's
 * home screen.
 */
export const ICON_PATHS = {
  tab: "/icon.svg",
  oldTab: "/favicon.ico",
  phone: "/apple-touch-icon.png",
};

/** The website's only script, which copies the text in a box. */
export const COPY_SCRIPT_PATH = "/copy-button.js";

const FONT = "Figtree, system-ui, sans-serif";
const CODE_FONT = '"Commit Mono", ui-monospace, monospace';

const STYLE = `
  @font-face { font-family: Figtree; src: url("${FONT_PATHS.text}") format("woff2"); font-weight: 300 900; font-display: swap; }
  @font-face { font-family: "Commit Mono"; src: url("${FONT_PATHS.code}") format("woff2"); font-display: swap; }
  :root { color-scheme: light dark; --background: #ffffff; --text: #161616; --muted: #5c5c5c; --rule: #e3e3e3; --border: #858585; --accent: #161616; --on-accent: #ffffff; --tint: #f5f5f5; --danger: #a3262a; --name: #116329; --command: #8a2536; --string: #0a3069; --literal: #0550ae; }
  @media (prefers-color-scheme: dark) { :root { --background: #121212; --text: #f2f2f2; --muted: #ababab; --rule: #333333; --border: #8a8a8a; --accent: #f2f2f2; --on-accent: #121212; --tint: #1e1e1e; --danger: #ff9f9c; --name: #7ee787; --command: #dd7f8b; --string: #a5d6ff; --literal: #79c0ff; } }
  *, *::before, *::after { box-sizing: border-box; }
  body { margin: 0; padding: 1rem clamp(1.25rem, 5vw, 2.5rem) 3rem; font: 1.0625rem/1.55 ${FONT}; color: var(--text); background: var(--background); overflow-wrap: anywhere; }
  main, nav { max-width: 40rem; margin-inline: auto; }
  main { padding-top: clamp(1.5rem, 6vw, 3.5rem); }
  nav, nav div { display: flex; flex-wrap: wrap; gap: 0 1.5rem; font-size: 1rem; }
  nav > :last-child { margin-left: auto; }
  nav a, nav button { display: inline-flex; align-items: center; min-height: 44px; text-decoration: none; }
  nav [aria-current] { font-weight: 600; text-decoration: underline; text-underline-offset: 0.4em; }
  h1 { margin: 0 0 1rem; font-size: clamp(2rem, 6vw, 2.5rem); line-height: 1.12; letter-spacing: -0.025em; font-weight: 600; text-wrap: balance; }
  h2 { margin: 0 0 0.75rem; font-size: 1.1875rem; line-height: 1.3; font-weight: 600; }
  h3 { margin: 2.25rem 0 0.5rem; font-size: 1.0625rem; font-weight: 600; }
  h4 { margin: 1.5rem 0 0.4rem; font-size: 1.0625rem; font-weight: 600; }
  h2 + h3 { margin-top: 1.25rem; }
  p { margin: 0 0 0.9rem; }
  a { color: var(--accent); text-underline-offset: 0.2em; }
  :focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
  section { padding-block: 2.25rem; border-top: 1px solid var(--rule); }
  section > :last-child { margin-bottom: 0; }
  h1 + section, section.notice { padding-top: 0.25rem; border-top: 0; }
  h1 + section > h2:first-child { margin-top: 1rem; }
  dl { display: grid; grid-template-columns: 11.5rem minmax(0, 1fr); gap: 0.85rem 1.5rem; margin: 0 0 1.25rem; }
  dt { color: var(--muted); font-size: 0.9375rem; line-height: 1.75; }
  dd { margin: 0; white-space: pre-wrap; }
  ol, ul { padding-left: 1.4rem; }
  li { margin-block: 0.4rem; text-wrap: pretty; }
  ul.plain { margin: 0; padding: 0; list-style: none; }
  ul.plain li { margin: 0; padding-block: 0.9rem; border-top: 1px solid var(--rule); }
  ul.plain li:first-child { padding-top: 0; border-top: 0; }
  ul.plain li > a:first-child { font-weight: 600; }
  .picture { display: block; width: 100%; max-width: 36.25rem; margin: 2.5rem auto; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
  .picture text { fill: currentColor; stroke: none; font-size: 15px; }
  .picture .strong { font-weight: 600; }
  .picture .middle { text-anchor: middle; }
  .key { display: grid; grid-template-columns: auto 1fr; gap: 0.9rem 0.75rem; margin: 1.75rem 0; }
  .key p { margin: 0; }
  .key span { width: 1.5rem; height: 1.5rem; margin-top: 0.05rem; border-radius: 50%; background: var(--accent); color: var(--on-accent); font-size: 0.9375rem; font-weight: 700; line-height: 1.5rem; text-align: center; }
  .picture .number { fill: var(--on-accent); font-weight: 700; text-anchor: middle; }
  .picture .solid { fill: currentColor; }
  .picture .tint { fill: var(--tint); stroke: none; }
  .picture .outlined { fill: var(--background); }
  .picture g.outlined { stroke-width: 1.25; }
  .picture .box { fill: var(--background); stroke: var(--rule); stroke-width: 1.5; }
  .picture .filled { fill: currentColor; stroke: var(--background); stroke-width: 1.5; }
  .picture .filled + .lines { stroke: var(--background); }
  .picture .shaft { stroke-width: 4; stroke-linecap: butt; }
  .picture .wall { stroke: var(--border); stroke-width: 3; stroke-linecap: butt; }
  .picture .end { text-anchor: end; }
  .picture .yours rect { fill: var(--tint); stroke: none; }
  .picture .dark rect { fill: currentColor; }
  .picture .dark text { fill: var(--on-accent); }
  .lead { color: var(--muted); font-size: 1.125rem; line-height: 1.5; }
  .muted { color: var(--muted); font-size: 0.9375rem; }
  p.muted a + a { margin-left: 0.75rem; }
  .words { margin: 0.2rem 0 0.9rem; white-space: pre-wrap; }
  li > .words { margin-bottom: 0; }
  .words + h2 { margin-top: 1.75rem; }
  p.notice { padding: 0.75rem 0.9rem; border-radius: 6px; background: var(--tint); }
  .progress { display: grid; grid-auto-flow: column; grid-auto-columns: 1fr; gap: 0.4rem; margin-bottom: 0.6rem; }
  .progress span { height: 4px; border-radius: 2px; background: var(--rule); }
  .progress .reached { background: var(--accent); }
  summary { min-height: 44px; margin-top: 1.25rem; padding-block: 0.6rem; font-weight: 600; cursor: pointer; }
  label { display: block; margin-top: 1rem; font-weight: 600; }
  input, textarea { display: block; width: 100%; min-height: 48px; margin-top: 0.35rem; padding: 0.6rem 0.85rem; font: inherit; font-weight: 400; color: var(--text); background: var(--background); border: 1px solid var(--border); border-radius: 6px; }
  textarea { min-height: 7rem; }
  code { display: block; margin-bottom: 0.9rem; padding-block: 0.9rem; border-block: 1px solid var(--rule); font: 0.875rem/1.7 ${CODE_FONT}; font-variant-ligatures: none; }
  code .name { color: var(--name); }
  code .command { color: var(--command); }
  code .string { color: var(--string); }
  code .literal { color: var(--literal); }
  .copy-label { margin: 1.5rem 0 0.4rem; font-weight: 600; }
  .copy { margin: 0 0 1.25rem; padding: 0.9rem 1rem; border: 1px solid var(--border); border-radius: 6px; background: var(--tint); }
  .copy-box { display: grid; margin-bottom: 1.25rem; }
  .copy-box > * { grid-area: 1 / 1; }
  .copy-box > .copy { margin: 0; padding-right: 3.5rem; }
  .copy-button { place-self: start end; width: 44px; min-height: 44px; margin: 0.35rem; padding: 0; border: 0; background: none; color: var(--text); }
  .copy-button:hover { background: var(--rule); }
  .copy-status { margin-left: 0.6rem; color: var(--muted); font-size: 0.9375rem; font-weight: 400; }
  .icon { flex: none; width: 0.96em; height: 0.96em; vertical-align: -0.13em; fill: none; stroke: currentColor; stroke-width: 2.25; stroke-linecap: round; stroke-linejoin: round; }
  .new-tab .icon { margin-left: 0.2em; }
  .button .icon { stroke-width: 2.75; }
  p code { display: inline; padding: 0; border: 0; font-size: 0.94em; line-height: inherit; }
  .exchange { margin-bottom: 2rem; scroll-margin-top: 1rem; }
  .exchange > div { display: grid; grid-template-columns: 1fr 2fr; border-block: 1px solid var(--rule); }
  .exchange > div > div { padding-block: 1rem 1.15rem; }
  .exchange > div > div + div { padding-left: 1.5rem; border-left: 1px solid var(--rule); }
  .exchange > div code { margin: 0.35rem 0 0; padding: 0; border: 0; }
  .exchange .answered { display: flex; align-items: baseline; justify-content: space-between; gap: 1rem; margin: 0; text-wrap: balance; }
  .refresh { padding-block: 0.75rem; text-decoration: none; white-space: nowrap; }
  @media (prefers-reduced-motion: no-preference) {
    .exchange:target > div > div { animation: run 0.9s ease-in-out both; }
    .exchange:target > div > div + div { animation-delay: 0.35s; }
    .exchange:target .refresh svg { animation: turn 0.9s ease-in-out; }
  }
  @keyframes run {
    0% { background: linear-gradient(var(--accent), var(--accent)) left top / 0 2px no-repeat; }
    45% { background: linear-gradient(var(--accent), var(--accent)) left top / 100% 2px no-repeat; }
    55% { background: linear-gradient(var(--accent), var(--accent)) right top / 100% 2px no-repeat; }
    100% { background: linear-gradient(var(--accent), var(--accent)) right top / 0 2px no-repeat; }
  }
  @keyframes turn { to { transform: rotate(1turn); } }
  @media (max-width: 30rem) { .exchange > div { grid-template-columns: 1fr; } .exchange > div > div + div { padding-left: 0; border-left: 0; border-top: 1px solid var(--rule); } }
  li > code { margin-block: 0.8rem; }
  .lines { white-space: pre-wrap; }
  form { margin: 0; }
  .actions { display: flex; flex-wrap: wrap; align-items: center; gap: 0.75rem; margin-top: 1.25rem; }
  button, .button { display: inline-flex; align-items: center; justify-content: center; min-height: 48px; padding: 0.6rem 1.125rem; border: 1px solid var(--accent); border-radius: 6px; background: var(--accent); color: var(--on-accent); font: inherit; line-height: 1.3; font-weight: 600; text-decoration: none; cursor: pointer; }
  label + button { margin-top: 1.25rem; }
  .actions + p, p + form, p + p:has(> .button) { margin-top: 1.25rem; }
  form + p { margin-top: 1.5rem; }
  .quiet { background: none; border-color: var(--border); color: var(--accent); }
  .danger { background: none; border-color: var(--danger); color: var(--danger); }
  nav form > button { margin: 0; border: 0; padding: 0; background: none; color: var(--accent); font-weight: 400; }
  .front { padding-top: clamp(1.5rem, 7vw, 4rem); }
  .front h1 { font-size: clamp(2.375rem, 8vw, 3.25rem); }
  .front .lead { margin-bottom: 1.5rem; }
  .front h2 { font-size: 1.5rem; text-wrap: balance; }
  .front h3 { margin-top: 2.5rem; font-size: 1.25rem; }
  .front h2 + h3 { margin-top: 1.5rem; }
  .choice { margin-bottom: 1rem; border-bottom: 1px solid var(--rule); }
  .choice > div { display: flex; align-items: center; justify-content: space-between; gap: 1.5rem; padding-block: 1.25rem; border-top: 1px solid var(--rule); }
  .front .choice h3 { margin: 0 0 0.25rem; }
  .choice p { margin: 0; color: var(--muted); }
  .choice .button { flex: none; width: 10rem; }
  .front section:first-of-type { margin-top: clamp(2rem, 7vw, 3.5rem); }
  @media (max-width: 34rem) {
    .picture { width: calc(100% + 2rem); margin-inline: -1rem; }
    .choice > div { flex-direction: column; align-items: flex-start; gap: 0.9rem; }
    nav div { order: 1; flex-basis: 100%; }
    dl { grid-template-columns: minmax(0, 1fr); gap: 0; }
    dd { margin-bottom: 0.85rem; }
  }
`;

const PAGES = [
  { name: "Home", path: "/" },
  { name: "Set up", path: "/setup" },
];
const MEMBER_PAGES = [
  { name: "Conversations", path: "/conversations" },
  { name: "Settings", path: "/settings" },
];
const HOST_PAGES = [...MEMBER_PAGES, { name: "People", path: "/people" }];

/**
 * The menu at the top of every page. Someone who hasn't joined yet sees only what they can open.
 * @param {import("../core/people.js").Person | null} person Whoever is signed in.
 * @param {string} [current] The path of the page they are on, if it's in the menu.
 */
function writeMenu(person, current) {
  const writeLinks = (/** @type {typeof PAGES} */ pages) =>
    pages.map(
      ({ name, path }) =>
        html`<a href="${path}" ${path === current && html`aria-current="page"`}>${name}</a>`,
    );
  return html`<nav>
    ${writeLinks(PAGES)}
    ${
      person?.status === "active" &&
      html`<div>${writeLinks(person.isHost ? HOST_PAGES : MEMBER_PAGES)}</div>`
    }
    ${
      person === null
        ? html`<a href="/sign-in">Sign in</a>`
        : writeAction("sign-out", {}, "Sign out")
    }
  </nav>`;
}

/** Only `writeCopyText` and `writeCopyCommand` write this, because every value is escaped. */
const COPY_BOX = /<(div|code) class="copy[ "]/;

/**
 * A page, and whether it has text to copy. If so, `answerHtml` lets it run the script for that.
 * @typedef {{ html: string, hasCopyButtons: boolean }} Page
 */

/**
 * @param {string} title
 * @param {SafeHtml} body
 * @param {import("../core/people.js").Person | null} [person] Whoever is signed in.
 * @param {{ above?: SafeHtml, current?: string, isFront?: boolean }} [look] What goes over the
 *   title, the page's path if it's in the menu, and whether this is the front page, which has a
 *   larger title.
 * @returns {Page}
 */
export function writePage(title, body, person = null, look = {}) {
  const { above, current, isFront = false } = look;
  const hasCopyButtons = COPY_BOX.test(body.text);
  const page = html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <link rel="icon" href="${ICON_PATHS.oldTab}" sizes="32x32" />
        <link rel="icon" href="${ICON_PATHS.tab}" type="image/svg+xml" />
        <link rel="apple-touch-icon" href="${ICON_PATHS.phone}" />
        <title>${title} - Inter-Account Agents</title>
        <style>
          ${new SafeHtml(STYLE)}
        </style>
        ${hasCopyButtons && html`<script src="${COPY_SCRIPT_PATH}" defer></script>`}
      </head>
      <body>
        ${writeMenu(person, current)}
        <main class="${isFront && "front"}">
          ${above}
          <h1>${title}</h1>
          ${body}
        </main>
      </body>
    </html>`;
  return { html: page.text, hasCopyButtons };
}

/**
 * A button that does one thing.
 * @param {string} action
 * @param {Record<string, string>} fields
 * @param {string} label
 * @param {"" | "quiet" | "danger"} [style]
 */
export function writeAction(action, fields, label, style = "") {
  return html`<form method="post" action="/do/${action}">
    ${Object.entries(fields).map(
      ([name, value]) => html`<input type="hidden" name="${name}" value="${value}" />`,
    )}
    <button class="${style}">${label}</button>
  </form>`;
}

/**
 * Writes times as the reader's own clock shows them, naming the zone.
 * @param {string} timeZone
 */
export function makeTimeWriter(timeZone) {
  const format = new Intl.DateTimeFormat("en-US", {
    dateStyle: "medium",
    timeStyle: "long",
    timeZone,
  });
  return (/** @type {number} */ time) => format.format(time);
}

/**
 * Writes the time of day alone, for something that just happened.
 * @param {string} timeZone
 */
export function makeClockWriter(timeZone) {
  const format = new Intl.DateTimeFormat("en-US", { timeStyle: "long", timeZone });
  return (/** @type {number} */ time) => format.format(time);
}
