/**
 * The `__Host-` prefix makes browsers refuse the cookie unless it came from exactly this server
 * over HTTPS.
 */
export const SESSION_COOKIE = "__Host-session";
export const SIGN_IN_COOKIE = "__Host-sign-in";
export const JOIN_COOKIE = "__Host-join";

/**
 * @param {string} name
 * @param {string} value
 * @param {number} maxAgeSeconds
 */
export const writeCookie = (name, value, maxAgeSeconds) =>
  `${name}=${value}; Path=/; Max-Age=${maxAgeSeconds}; Secure; HttpOnly; SameSite=Lax`;

/**
 * @param {Request} request
 * @param {string} name
 */
export function readCookie(request, name) {
  for (const part of (request.headers.get("Cookie") ?? "").split(";")) {
    const [key, ...value] = part.trim().split("=");
    if (key === name) return value.join("=");
  }
  return null;
}
