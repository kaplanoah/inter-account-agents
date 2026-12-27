const API = "https://api.cloudflare.com/client/v4";
const REQUEST_TIMEOUT_MS = 30_000;
const NOT_REGISTERED = 10007;

/**
 * @typedef {{ accountId: string, token: string, fetcher: typeof fetch }} Access
 */

/**
 * @param {Access} access
 * @param {RequestInit} [options]
 * @returns {Promise<{ result: any, codes: number[], problem: string }>}
 */
async function askCloudflare({ accountId, token, fetcher }, options = {}) {
  const response = await fetcher(`${API}/accounts/${accountId}/workers/subdomain`, {
    ...options,
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  }).catch(() => {
    throw new Error("Cloudflare didn't answer. Check your internet connection.");
  });
  const answer = /** @type {any} */ (await response.json().catch(() => null));
  const errors = /** @type {{ code: number, message: string }[]} */ (answer?.errors ?? []);
  return {
    result: answer?.success === true ? answer.result : null,
    codes: errors.map(({ code }) => code),
    problem: errors.map(({ message }) => message).join(" ") || `Status ${response.status}.`,
  };
}

/**
 * The account's part of every workers.dev address, or null when it has none yet.
 * @param {Access} access
 * @returns {Promise<string | null>}
 */
export async function findSubdomain(access) {
  const { result, codes, problem } = await askCloudflare(access);
  if (typeof result?.subdomain === "string") return result.subdomain;
  if (codes.includes(NOT_REGISTERED)) return null;
  throw new Error(`Cloudflare didn't give your workers.dev address. ${problem}`);
}

/**
 * Takes a subdomain for the account. Without one, `problem` is what Cloudflare said.
 * @param {Access} access
 * @param {string} subdomain
 * @returns {Promise<{ subdomain: string | null, problem: string }>}
 */
export async function registerSubdomain(access, subdomain) {
  const { result, problem } = await askCloudflare(access, {
    method: "PUT",
    body: JSON.stringify({ subdomain }),
  });
  return { subdomain: typeof result?.subdomain === "string" ? result.subdomain : null, problem };
}
