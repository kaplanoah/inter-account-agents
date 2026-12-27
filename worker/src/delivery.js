import { openText } from "./server-keys.js";

/** What each alert says. The service that carries it sees no name, topic or message. */
const ALERT_TEXTS = {
  invitation: "Someone invited you to a conversation. Ask Claude to check Inter-Account Agents.",
  message: "You have a new message. Ask Claude to check Inter-Account Agents.",
  needs_you: "Your Claude has a question for you. Ask Claude to check Inter-Account Agents.",
  finished: "A conversation finished. Ask Claude to check Inter-Account Agents.",
  limit: "A conversation reached a limit and stopped. Ask Claude to check Inter-Account Agents.",
  action:
    "Your Claude has something ready to do for you. Nothing happens until you approve it. Open the Inter-Account Agents website.",
  resting:
    "Your background Claude has reached a limit and stopped for now. It goes on by itself later. Open the Inter-Account Agents website to see when.",
  wake_failed:
    "Your background Claude could not be started. Open the Inter-Account Agents website to see how to fix it.",
  no_answer:
    "Your background Claude started but did not answer. Open the Inter-Account Agents website to see how to fix it.",
};

const FIRE_URL =
  /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/[A-Za-z0-9_-]{1,100}\/fire$/;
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

/**
 * @param {{ kind: import("./core/alerts.js").AlertKind, channel: string }} alert
 * @param {typeof fetch} fetcher
 */
export async function sendAlert({ kind, channel }, fetcher) {
  try {
    const response = await fetcher(`https://ntfy.sh/${channel}`, {
      method: "POST",
      headers: { Title: "Inter-Account Agents" },
      body: ALERT_TEXTS[kind],
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}
