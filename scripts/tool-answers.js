/**
 * How a command line tool ended.
 * @typedef {{ status: number | null, stdout: string | null, stderr: string | null, error?: Error }} ToolResult
 */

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
 * @param {ToolResult} result
 * @returns {string}
 */
export function readWranglerAnswer(args, { status, stdout, stderr, error }) {
  const isSuccess = args.some((arg) => arg === "--json" || arg === "json")
    ? // whoami also fails when nobody is signed in, but says so in JSON.
      isJson(stdout ?? "") && (status === 0 || args[0] === "whoami")
    : status === 0;
  if (stdout !== null && isSuccess) return stdout;
  throw makeToolError("Wrangler, Cloudflare's tool,", args, { stdout, stderr, error });
}

/**
 * What another command line tool printed, or an error with its own words when it failed.
 * @param {string} tool
 * @param {string[]} args
 * @param {ToolResult} result
 * @returns {string}
 */
export function readToolAnswer(tool, args, { status, stdout, stderr, error }) {
  if (stdout !== null && status === 0) return stdout;
  throw makeToolError(`\`${tool}\``, args, { stdout, stderr, error });
}

/**
 * @param {string} tool
 * @param {string[]} args
 * @param {Pick<ToolResult, "stdout" | "stderr" | "error">} result
 */
function makeToolError(tool, args, { stdout, stderr, error }) {
  // What auth prints can hold a token, so it never reaches an error.
  const printed = args[0] === "auth" ? "" : stdout?.trim();
  const reason = stderr?.trim() || printed || error?.message || "It gave no reason.";
  return new Error(`${tool} couldn't run \`${args.slice(0, 2).join(" ")}\`:\n${reason}`);
}
