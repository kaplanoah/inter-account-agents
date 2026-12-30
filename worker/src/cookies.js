/**
 * The `__Host-` prefix makes browsers refuse the cookie unless it came from exactly this server
 * over HTTPS.
 */
export const SESSION_COOKIE = "__Host-session";
export const SIGN_IN_COOKIE = "__Host-sign-in";
/** The link someone opened, until they ask to join with it. */
export const INVITATION_COOKIE = "__Host-invitation";
/** Shows the browser that asked to join what became of it. */
export const JOIN_COOKIE = "__Host-join";
/** The link that the host sent the owner of another system. */
export const OFFER_COOKIE = "__Host-link-offer";
/** Which GitHub account that owner has, sealed. */
export const OFFER_ACCOUNT_COOKIE = "__Host-link-account";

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
