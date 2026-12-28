import { openText } from "./server-keys.js";

/** What a Claude scheduled task's address looks like. The website's forms check it as well. */
export const FIRE_URL =
  /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/(\w|-){1,100}\/fire$/;
const REQUEST_TIMEOUT_MS = 20_000;
const MAX_RETRY_MS = 24 * 60 * 60_000;

/**
 * Whether an address really is a Claude scheduled task's, so the server calls nothing else.
 * @param {string} url
 */
export const isFireUrl = (url) => FIRE_URL.test(url);

/**
 * @typedef {"sent" | "refused" | "unclear" | { retryAfterMs: number | null }} WakeResult
 */

/**
 * Starts one background session. It is told only its turn code; everything else it has to fetch
 * through the server, which checks it again.
 * @param {Omit<import("./core/wakeups.js").ClaimedWakeup, "id">} wakeup
 * @param {string} serverSecret
 * @param {typeof fetch} fetcher
 * @returns {Promise<WakeResult>}
 */
export async function sendWakeup(
  { personId, fireUrl, sealedKey, turnCode },
  serverSecret,
  fetcher,
) {
  const key = await openText(sealedKey, { serverSecret, use: "wake-key", owner: personId });
  if (key === null || !isFireUrl(fireUrl)) return "refused";
  try {
    const response = await fetcher(fireUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        "anthropic-beta": "experimental-cc-routine-2026-04-01",
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({ text: `Turn code: ${turnCode}` }),
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return readWakeResponse(response);
  } catch {
    return "unclear";
  }
}

/**
 * @param {Response} response
 * @returns {WakeResult}
 */
function readWakeResponse(response) {
  if (response.ok) return "sent";
  if (response.status === 429) {
    const seconds = Number(response.headers.get("Retry-After"));
    return { retryAfterMs: seconds > 0 ? Math.min(seconds * 1000, MAX_RETRY_MS) : null };
  }
  return response.status >= 500 || response.status === 408 ? "unclear" : "refused";
}
