/**
 * Where in the code an error came from. An error's own words can repeat what it was given, such as
 * the text it couldn't parse, so everything up to the end of them is left out.
 * @param {Error} error
 */
function findPlaces({ message, stack = "" }) {
  const start = stack.indexOf(message);
  if (start === -1) return "";
  const lines = stack.slice(start + message.length).split("\n");
  return lines
    .filter((line) => /^\s+at /.test(line))
    .map((line) => `\n${line}`)
    .join("");
}

/**
 * Logs an unexpected error without its message. Friends who check the server can read the live
 * logs, so nothing a person wrote may reach them (docs/security.md).
 * @param {string} what What failed, in fixed words.
 * @param {unknown} error
 */
export function logProblem(what, error) {
  const isError = error instanceof Error;
  console.error(`${what}: ${isError ? error.name + findPlaces(error) : "not an error"}`);
}

/**
 * Stops libraries from writing warnings. The sign-in library's repeat what a request said, and
 * anyone can send one, so a stranger could put words in front of whoever reads the logs.
 */
export function silenceWarnings() {
  console.warn = () => {};
}

/**
 * Runs something in the store. Cloudflare logs whatever the store throws, message included, so an
 * unexpected error is logged here instead, and one that says nothing takes its place.
 * @template Answer
 * @param {string} what
 * @param {() => Promise<Answer>} run
 */
export async function hideDetails(what, run) {
  try {
    return await run();
  } catch (error) {
    logProblem(what, error);
    // eslint-disable-next-line preserve-caught-error -- Cloudflare would log the cause too.
    throw new Error("The server hit a problem it didn't expect. Try again in a minute.");
  }
}
