/** @param {string} text */
function isJson(text) {
  try {
    JSON.parse(text);
    return true;
  } catch {
    return false;
  }
}

/**
 * What Wrangler printed, or an error that carries Wrangler's own words when it failed.
 * @param {string[]} args
 * @param {{ status: number | null, stdout: string | null, stderr: string | null, error?: Error }} result
 * @returns {string}
 */
export function readWranglerAnswer(args, { status, stdout, stderr, error }) {
  const isSuccess = args.some((arg) => arg === "--json" || arg === "json")
    ? // whoami also fails when nobody is signed in, but says so in JSON.
      isJson(stdout ?? "") && (status === 0 || args[0] === "whoami")
    : status === 0;
  if (stdout !== null && isSuccess) return stdout;
  // What auth prints can hold a token, so it never reaches an error.
  const printed = args[0] === "auth" ? "" : stdout?.trim();
  const reason = stderr?.trim() || printed || error?.message || "It gave no reason.";
  throw new Error(`Wrangler, Cloudflare's tool, couldn't run \`${args[0]}\`:\n${reason}`);
}
