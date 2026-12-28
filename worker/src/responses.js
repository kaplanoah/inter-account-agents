import { COPY_SCRIPT_PATH } from "./pages/html.js";

/**
 * Sent with every answer: nothing on the way keeps a copy, browsers don't guess the content type,
 * no page can frame an answer, and an answer can't load or run anything. Other websites never learn
 * an address here. `no-referrer` would do that too, but it makes browsers hide where a form came
 * from, which `answerForm` checks.
 *
 * Cross-Origin-Opener-Policy is left out on purpose. Claude may open `/authorize` in a pop-up and
 * wait for it to come back, and that header would cut the pop-up off from Claude's page for good.
 */
const SAFE_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Permissions-Policy": "camera=(), geolocation=(), microphone=(), payment=(), usb=()",
  "Referrer-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
};

/** @param {Request} request */
export const isReading = ({ method }) => method === "GET" || method === "HEAD";

/**
 * @param {string} text
 * @param {number} [status]
 * @param {Record<string, string>} [headers]
 */
export function answerText(text, status = 200, headers = {}) {
  return new Response(text, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", ...SAFE_HEADERS, ...headers },
  });
}

/**
 * @param {unknown} body
 * @param {number} [status]
 */
export function answerJson(body, status = 200) {
  return Response.json(body, { status, headers: SAFE_HEADERS });
}

// Lets an app that lists this server, such as Claude, show its icon.
const SHOWN_ANYWHERE = { "Cross-Origin-Resource-Policy": "cross-origin" };

/** @type {Record<string, Record<string, string>>} */
const PUBLIC_FILE_HEADERS = {
  woff2: {
    "Content-Type": "font/woff2",
    "Cache-Control": "public, max-age=31536000, immutable",
  },
  // Not kept, so that a page never runs an older version of it.
  js: { "Content-Type": "text/javascript; charset=utf-8" },
  svg: {
    ...SHOWN_ANYWHERE,
    "Content-Type": "image/svg+xml",
    "Cache-Control": "public, max-age=86400",
    // The icon's own style turns it light in dark mode.
    "Content-Security-Policy":
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  },
  ico: {
    ...SHOWN_ANYWHERE,
    "Content-Type": "image/x-icon",
    "Cache-Control": "public, max-age=86400",
  },
  png: { ...SHOWN_ANYWHERE, "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" },
};

/**
 * A font, an icon, or the script the pages use. It is public and the same for everyone, so browsers
 * may keep a font for a year, and an icon for a day, because a new icon keeps its address.
 * @param {string} path
 * @param {Uint8Array<ArrayBuffer>} bytes
 */
export function answerPublicFile(path, bytes) {
  const extension = path.slice(path.lastIndexOf(".") + 1);
  return new Response(bytes, { headers: { ...SAFE_HEADERS, ...PUBLIC_FILE_HEADERS[extension] } });
}

/**
 * A page of the website. It runs no scripts, except the one that copies text if it has any to copy,
 * and its forms can go only here.
 * @param {Request} request
 * @param {import("./pages/html.js").Page} page
 * @param {{ status?: number, cookies?: string[], refresh?: { seconds: number, address?: string }, isAddressSecret?: boolean }} [options]
 *   `refresh` loads the page again after a while, or goes on to another address. `isAddressSecret`
 *   keeps the page's address from this server's own logs too, when someone follows a link. Such a
 *   page can have no forms.
 */
export function answerHtml(request, { html, hasCopyButtons }, options = {}) {
  const { status = 200, cookies = [], refresh, isAddressSecret = false } = options;
  const script = new URL(COPY_SCRIPT_PATH, request.url).href;
  const headers = new Headers({
    ...SAFE_HEADERS,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": [
      "default-src 'none'",
      ...(hasCopyButtons ? [`script-src ${script}`] : []),
      "style-src 'unsafe-inline'",
      "font-src 'self'",
      // Browsers count a tab's icon as an image.
      "img-src 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ].join("; "),
  });
  if (isAddressSecret) headers.set("Referrer-Policy", "no-referrer");
  if (refresh !== undefined) headers.set("Refresh", writeRefresh(refresh));
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(html, { status, headers });
}

/** @param {{ seconds: number, address?: string }} refresh */
const writeRefresh = ({ seconds, address }) =>
  address === undefined ? String(seconds) : `${seconds};url=${new URL(address).href}`;

/**
 * @param {string} location
 * @param {string[]} [cookies]
 */
export function redirectTo(location, cookies = []) {
  const headers = new Headers({ ...SAFE_HEADERS, Location: location });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
}
