import { readBody } from "../request-body.js";
import { isLinkAddress } from "./link-addresses.js";
import { LINK_EXTENSION } from "./link-messages.js";

/**
 * Sends one message to a linked system, over A2A.
 * @typedef {typeof REFUSALS[number]} DeliveryRefusal
 * @typedef {{ is: "sent" } | { is: "refused", reason: DeliveryRefusal | "OTHER" } | { is: "unclear", retryAfterMs: number | null }} DeliveryResult
 *   `unclear` is worth another try. The other system tells a second try from a second message.
 */

/** Short, because the alarm that starts everyone's sessions waits for it. */
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_ANSWER_BYTES = 16 * 1024;

/** The reasons the format has. Any other is kept as OTHER, because the words are the other side's. */
const REFUSALS = /** @type {const} */ ([
  "NOT_ACCEPTED",
  "EXPIRED",
  "DATED_AHEAD",
  "ID_REUSED",
  "TERMS_CHANGED",
  "WRONG_THREAD",
  "NOT_ALLOWED",
  "TEXT_REFUSED",
]);

const TEMPORARY = new Set(["PAUSED", "LIMIT_REACHED", "UNAVAILABLE"]);

/**
 * @param {{ address: string, message: import("./a2a-requests.js").A2AMessage }} sending
 * @param {typeof fetch} fetcher
 * @returns {Promise<DeliveryResult>}
 */
export async function deliverLinkMessage({ address, message }, fetcher) {
  if (!isLinkAddress(address)) return { is: "refused", reason: "OTHER" };
  try {
    const response = await fetcher(address, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "A2A-Version": "1.0",
        "A2A-Extensions": LINK_EXTENSION,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: message.messageId,
        method: "SendMessage",
        params: { message },
      }),
      // Only the address that both owners confirmed gets the message.
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return tryAgain(Number(response.headers.get("Retry-After")));
    }
    return readAnswer(await readBody(response, MAX_ANSWER_BYTES), message.messageId);
  } catch {
    return tryAgain();
  }
}

/** @param {number} [seconds] @returns {DeliveryResult} */
const tryAgain = (seconds = 0) => ({
  is: "unclear",
  retryAfterMs: seconds > 0 && Number.isFinite(seconds) ? Math.ceil(seconds * 1000) : null,
});

/**
 * Takes only what happened from the answer. None of its words are kept or shown.
 * @param {string | null} body
 * @param {string} requestId
 * @returns {DeliveryResult}
 */
function readAnswer(body, requestId) {
  /** @type {any} */
  let answer;
  try {
    answer = JSON.parse(body ?? "");
  } catch {
    return tryAgain();
  }
  if (answer?.jsonrpc !== "2.0" || answer.id !== requestId) return tryAgain();
  const { result, error } = answer;
  if (error === undefined) return result?.message === undefined ? tryAgain() : { is: "sent" };
  const details = Array.isArray(error?.data) ? error.data : [];
  const given = findDetail(details, "ErrorInfo")?.reason;
  const delay = findDetail(details, "RetryInfo")?.retryDelay;
  if (TEMPORARY.has(given) || typeof delay === "string") {
    return tryAgain(/^\d{1,9}(\.\d{1,9})?s$/.test(delay) ? Number.parseFloat(delay) : 0);
  }
  return { is: "refused", reason: REFUSALS.find((reason) => reason === given) ?? "OTHER" };
}

/**
 * @param {any[]} details
 * @param {string} type
 */
const findDetail = (details, type) =>
  details.find((detail) => detail?.["@type"] === `type.googleapis.com/google.rpc.${type}`);
