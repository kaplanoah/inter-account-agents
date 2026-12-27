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

const STYLE = `
  :root { color-scheme: light dark; --background: #eff2f7; --card: #ffffff; --text: #17253c; --muted: #4d5b73; --rule: #ced8e8; --border: #73819b; --accent: #2149a5; --on-accent: #ffffff; --tint: #eaf0fc; --danger: #9b242a; }
  @media (prefers-color-scheme: dark) { :root { --background: #111722; --card: #1a2332; --text: #eaf0fd; --muted: #b5c2da; --rule: #3b4a62; --border: #8596b3; --accent: #a9c3ff; --on-accent: #14213d; --tint: #273955; --danger: #ffaaa9; } }
  *, *::before, *::after { box-sizing: border-box; }
  body { margin: 0; padding: clamp(1rem, 4vw, 2rem); font: 1rem/1.5 system-ui, sans-serif; color: var(--text); background: var(--background); overflow-wrap: anywhere; }
  main, nav { max-width: 40rem; margin-inline: auto; }
  nav { display: flex; flex-wrap: wrap; gap: 0 1.25rem; margin-bottom: 0.5rem; }
  nav a, nav button { display: inline-flex; align-items: center; min-height: 44px; }
  h1 { font-size: 1.6rem; line-height: 1.2; }
  h2 { font-size: 1.15rem; margin: 0 0 0.5rem; }
  a { color: var(--accent); }
  :focus-visible { outline: 3px solid var(--accent); outline-offset: 3px; }
  section { margin-top: 1rem; padding: 1rem 1.25rem; background: var(--card); border: 1px solid var(--rule); border-radius: 14px; }
  section > :first-child { margin-top: 0; }
  section > :last-child { margin-bottom: 0; }
  dt { color: var(--muted); font-size: 0.875rem; }
  dd { margin: 0 0 0.75rem; white-space: pre-wrap; }
  ul.plain { padding: 0; list-style: none; }
  ul.plain li { padding-block: 0.6rem; border-top: 1px solid var(--rule); }
  .muted { color: var(--muted); font-size: 0.875rem; }
  .words { margin: 0.2rem 0 0; white-space: pre-wrap; }
  .notice { padding: 0.75rem 0.9rem; border-radius: 8px; background: var(--tint); }
  .problem { border: 2px solid var(--danger); }
  label { display: block; margin-top: 0.9rem; font-weight: 600; }
  input, textarea { display: block; width: 100%; min-height: 44px; margin-top: 0.25rem; padding: 0.5rem 0.65rem; font: inherit; color: var(--text); background: var(--card); border: 1px solid var(--border); border-radius: 7px; }
  textarea { min-height: 7rem; }
  code { display: block; padding: 0.6rem 0.8rem; border-radius: 8px; background: var(--tint); font: 0.9rem ui-monospace, monospace; user-select: all; }
  .document h2 { margin-top: 1.75rem; }
  .document li { margin-block: 0.4rem; }
  .document code { display: inline; padding: 0.1rem 0.3rem; border-radius: 4px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { padding: 0.5rem 0.75rem 0.5rem 0; border-top: 1px solid var(--rule); text-align: left; vertical-align: top; }
  form { margin: 0; }
  .actions { display: flex; flex-wrap: wrap; gap: 0.75rem; margin-top: 1rem; }
  button, .button { min-height: 46px; padding: 0.55rem 1.1rem; border: 1px solid transparent; border-radius: 8px; background: var(--accent); color: var(--on-accent); font: inherit; font-weight: 600; text-decoration: none; cursor: pointer; }
  form > button { margin-top: 1rem; }
  .actions form > button { margin-top: 0; }
  .button { display: inline-flex; align-items: center; }
  button.quiet { background: none; border-color: var(--border); color: var(--accent); }
  button.danger { background: none; border-color: var(--danger); color: var(--danger); }
  nav form > button { margin: 0; border: 0; padding: 0; background: none; color: var(--accent); font-weight: 400; text-decoration: underline; }
`;

/**
 * @param {string} title
 * @param {SafeHtml} body
 * @param {import("../core/people.js").Person | null} [person] Whoever is signed in and has joined.
 */
export function writePage(title, body, person = null) {
  const navigation =
    person !== null &&
    html`<nav aria-label="Main">
      <a href="/">Conversations</a> <a href="/settings">Settings</a>
      ${person.isHost && html`<a href="/people">People</a>`}
      ${writeAction("sign-out", {}, "Sign out")}
    </nav>`;
  return html`<!doctype html>
    <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1" />
        <title>${title} - Inter-Account Agents</title>
        <style>
          ${new SafeHtml(STYLE)}
        </style>
      </head>
      <body>
        ${navigation}
        <main>
          <h1>${title}</h1>
          ${body}
        </main>
      </body>
    </html>`.text;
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
