// Puts your own server online, from a copy of the public repository:
//   npm run setup
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { setUpServer } from "./server-setup.js";
import { ask, logIn, openPage, runSetup, wrangler } from "./terminal.js";

/** @param {string[]} args */
const runGit = (...args) => execFileSync("git", args, { encoding: "utf8", stdio: "pipe" }).trim();

/** The commit going live, which must be public so friends can check the server runs it. */
function readCommit() {
  if (runGit("status", "--porcelain") !== "") {
    throw new Error("This copy has changes. Run setup from a fresh copy of the repository.");
  }
  runGit("fetch", "--quiet", "origin", "main");
  const commit = runGit("rev-parse", "HEAD");
  if (commit !== runGit("rev-parse", "origin/main")) {
    throw new Error("This copy isn't the newest one. Run `git switch main && git pull && npm ci`.");
  }
  return commit;
}

await runSetup("npm run setup", () =>
  setUpServer({
    ask,
    say: console.log,
    openPage,
    wrangler,
    logIn,
    readCommit,
    makeSecret: () => randomBytes(48).toString("base64url"),
    fetcher: fetch,
    pause,
  }),
);
