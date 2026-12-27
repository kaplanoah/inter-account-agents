// Checks that a live server runs this repository's code. Anyone the host gives a read-only
// Cloudflare token can run it, from a copy of the public repository:
//   npm run check-server -- https://inter-account-agents.example.workers.dev ACCOUNT_ID
import { execFileSync } from "node:child_process";
import { describeBuild } from "./build-worker.js";
import { readLiveWorker } from "./cloudflare-api.js";
import { findServerDifferences } from "./compare-server.js";

/** @param {string[]} args */
const runGit = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }).trim();

/**
 * Makes sure this copy is the public code the server says it runs, unchanged.
 * @param {string} message
 */
function checkCommit(message) {
  if (!/^[0-9a-f]{40}$/.test(message)) {
    throw new Error("The live deploy doesn't say which commit it is, so there's nothing to build.");
  }
  if (runGit("status", "--porcelain") !== "") {
    throw new Error("This copy has changes. Use a fresh copy of the public repository.");
  }
  const isShallow = runGit("rev-parse", "--is-shallow-repository") === "true";
  runGit("fetch", "--quiet", ...(isShallow ? ["--unshallow"] : []), "origin", "main");
  try {
    runGit("merge-base", "--is-ancestor", message, "origin/main");
  } catch {
    throw new Error(`The server says it runs ${message}, which isn't in the public main branch.`);
  }
  if (runGit("rev-parse", "HEAD") !== message) {
    throw new Error(
      `The server runs a different commit than this copy. Run this, then check again:\n  git checkout ${message} && npm ci`,
    );
  }
}

try {
  const [server, accountId] = process.argv.slice(2);
  const address = URL.parse(server ?? "");
  const name = /^([a-z0-9-]+)\.[a-z0-9-]+\.workers\.dev$/.exec(address?.host ?? "")?.[1];
  if (!address || address.protocol !== "https:" || !name || !/^[0-9a-f]{32}$/.test(accountId)) {
    throw new Error("Use: npm run check-server -- https://NAME.SUBDOMAIN.workers.dev ACCOUNT_ID");
  }
  const live = await readLiveWorker(
    { accountId, name },
    // In a Claude cloud session the real token is a network secret, added after this leaves.
    { token: process.env.CLOUDFLARE_API_TOKEN ?? "network-secret", fetcher: fetch },
  );
  checkCommit(live.message);
  const differences = findServerDifferences({ address, ...live, build: describeBuild() });
  if (differences.length > 0) {
    throw new Error(["It does NOT match the public code:", ...differences].join("\n- "));
  }
  console.log(
    [
      `Match. Right now ${address.host} runs exactly the public code at ${live.message}.`,
      `From: ${runGit("remote", "get-url", "origin")}`,
      "This can't show what ran before or will run later, and the host can still read stored messages through Cloudflare.",
    ].join("\n"),
  );
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
