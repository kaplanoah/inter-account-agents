const API = "https://api.cloudflare.com/client/v4";
const REQUEST_TIMEOUT_MS = 60_000;

/**
 * Reads from Cloudflare's API with a token that can only read one Worker.
 * @param {string} path
 * @param {{ token: string, fetcher: typeof fetch }} access
 * @returns {Promise<any>}
 */
async function readCloudflare(path, { token, fetcher }) {
  const response = await fetcher(API + path, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  }).catch(() => {
    throw new Error(
      "Couldn't reach api.cloudflare.com. In a cloud session, its network must allow it.",
    );
  });
  const answer = await response.json().catch(() => null);
  if (response.ok && answer?.success === true) return answer.result;
  const reasons = (answer?.errors ?? []).map((/** @type {any} */ error) => error.message);
  throw new Error(
    `Cloudflare refused (${response.status}). ${reasons.join(" ")} Check the token and account ID. A token for a check lasts only a day or two, so you may need a new one from the host.`,
  );
}

/**
 * The Worker, and every version of it that is answering people now.
 * @param {{ accountId: string, name: string }} worker
 * @param {{ token: string, fetcher: typeof fetch }} access
 */
export async function readLiveWorker({ accountId, name }, access) {
  const account = `/accounts/${accountId}/workers`;
  const worker = await readCloudflare(`${account}/workers/${name}`, access);
  const { deployments } = await readCloudflare(`${account}/scripts/${name}/deployments`, access);
  // The first deployment is the live one. It can split people between versions.
  const live = deployments[0] ?? { versions: [] };
  const versions = await Promise.all(
    live.versions.map((/** @type {{ version_id: string }} */ { version_id: id }) =>
      readCloudflare(`${account}/workers/${name}/versions/${id}?include=modules`, access),
    ),
  );
  return {
    worker: /** @type {import("./compare-server.js").Worker} */ (worker),
    versions: /** @type {import("./compare-server.js").Version[]} */ (versions),
    message: String(live.annotations?.["workers/message"] ?? ""),
  };
}
