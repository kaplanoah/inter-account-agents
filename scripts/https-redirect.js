const REQUEST_TIMEOUT_MS = 10_000;

/**
 * Whether asking over plain HTTP is answered only by being sent to the same address over HTTPS.
 * @param {string} siteUrl
 * @param {typeof fetch} fetcher
 */
export async function isSentToHttps(siteUrl, fetcher) {
  const secure = new URL("/health", siteUrl);
  const plain = new URL(secure);
  plain.protocol = "http:";
  const { status, headers } = await fetcher(plain, {
    redirect: "manual",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const isLasting = status === 301 || status === 308;
  return isLasting && headers.get("location") === secure.href;
}
