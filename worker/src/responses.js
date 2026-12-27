/**
 * Sent with every answer: nothing on the way keeps a copy, browsers don't guess the content type,
 * no page can frame an answer, and an answer can't load or run anything. Other websites never learn
 * an address here. `no-referrer` would do that too, but it makes browsers hide where a form came
 * from, which `answerForm` checks.
 */
const SAFE_HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; frame-ancestors 'none'",
  "Referrer-Policy": "same-origin",
  "Strict-Transport-Security": "max-age=31536000",
  "X-Content-Type-Options": "nosniff",
};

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

/** @type {Record<string, Record<string, string>>} */
const PUBLIC_FILE_HEADERS = {
  woff2: {
    "Content-Type": "font/woff2",
    "Cache-Control": "public, max-age=31536000, immutable",
  },
  svg: {
    "Content-Type": "image/svg+xml",
    "Cache-Control": "public, max-age=86400",
    // The icon's own style turns it light in dark mode.
    "Content-Security-Policy":
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
  },
  ico: { "Content-Type": "image/x-icon", "Cache-Control": "public, max-age=86400" },
  png: { "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" },
};

/**
 * A font or an icon the pages use. It is public and the same for everyone, so browsers may keep it:
 * a font for a year, and an icon for a day, because a new icon keeps its address.
 * @param {string} path
 * @param {Uint8Array<ArrayBuffer>} bytes
 */
export function answerPublicFile(path, bytes) {
  const extension = path.slice(path.lastIndexOf(".") + 1);
  return new Response(bytes, { headers: { ...SAFE_HEADERS, ...PUBLIC_FILE_HEADERS[extension] } });
}

/**
 * A page of the website. It has no scripts, and its forms can go only to this server.
 * @param {string} html
 * @param {{ status?: number, cookies?: string[], refresh?: { seconds: number, address?: string } }} [options]
 *   `refresh` loads the page again after a while, or goes on to another address.
 */
export function answerHtml(html, { status = 200, cookies = [], refresh } = {}) {
  const headers = new Headers({
    ...SAFE_HEADERS,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": [
      "default-src 'none'",
      "style-src 'unsafe-inline'",
      "font-src 'self'",
      // Browsers count a tab's icon as an image.
      "img-src 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ].join("; "),
  });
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
