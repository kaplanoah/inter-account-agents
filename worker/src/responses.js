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

/**
 * A font the pages use. It is public and the same for everyone, so browsers may keep it.
 * @param {Uint8Array<ArrayBuffer>} font
 */
export function answerFont(font) {
  return new Response(font, {
    headers: {
      ...SAFE_HEADERS,
      "Content-Type": "font/woff2",
      "Cache-Control": "public, max-age=31536000, immutable",
    },
  });
}

/**
 * A page of the website. It has no scripts, and its forms can go only to this server and, for the
 * page that lets a Claude in, back to the app that asked.
 * @param {string} html
 * @param {{ status?: number, cookies?: string[], formTargets?: string[] }} [options]
 */
export function answerHtml(html, { status = 200, cookies = [], formTargets = [] } = {}) {
  const headers = new Headers({
    ...SAFE_HEADERS,
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": [
      "default-src 'none'",
      "style-src 'unsafe-inline'",
      "font-src 'self'",
      ["form-action 'self'", ...formTargets].join(" "),
      "frame-ancestors 'none'",
      "base-uri 'none'",
    ].join("; "),
  });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(html, { status, headers });
}

/**
 * @param {string} location
 * @param {string[]} [cookies]
 */
export function redirectTo(location, cookies = []) {
  const headers = new Headers({ ...SAFE_HEADERS, Location: location });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
}
