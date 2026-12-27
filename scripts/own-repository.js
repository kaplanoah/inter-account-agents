import { execFileSync } from "node:child_process";

/**
 * The full name, like owner/name, of the GitHub repository at an address Git uses.
 * @param {string} address
 */
export function parseRepositoryName(address) {
  const name = /[:/]([\w.-]+\/[\w.-]+?)(?:\.git)?\/?$/.exec(address.trim())?.[1];
  if (name === undefined) throw new Error(`"${address}" isn't the address of a GitHub repository.`);
  return name;
}

/**
 * The repository this copy was cloned from. In a fork's copy that is the fork, which GitHub's own
 * command line tool can mistake for the project it was forked from.
 */
export function readOwnRepository() {
  let address;
  try {
    address = execFileSync("git", ["remote", "get-url", "origin"], {
      encoding: "utf8",
      stdio: "pipe",
    });
  } catch (error) {
    throw new Error(
      "This folder isn't a copy of a GitHub repository. Clone yours with `git clone`, and run this there.",
      { cause: error },
    );
  }
  return parseRepositoryName(address);
}
