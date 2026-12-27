// Puts your own server online, from a copy of the public repository:
//   npm run setup
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { setTimeout as pause } from "node:timers/promises";
import { setUpServer } from "./server-setup.js";
import { findMissingPrerequisite } from "./setup-prerequisites.js";
import { readWranglerAnswer } from "./wrangler-answer.js";

const CONFIG = ["--config", "worker/wrangler.toml"];
const OPENERS = /** @type {Record<string, string[]>} */ ({
  darwin: ["open"],
  win32: ["rundll32", "url.dll,FileProtocolHandler"],
});

const IS_WINDOWS = process.platform === "win32";

function checkComputer() {
  const missing = findMissingPrerequisite({
    nodeVersion: process.version,
    neededNode: JSON.parse(readFileSync("package.json", "utf8")).engines.node,
    hasPackages: existsSync("node_modules/wrangler"),
    isTerminal: process.stdin.isTTY === true,
    folder: process.cwd(),
  });
  if (missing !== null) throw new Error(missing);
}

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

/**
 * @param {string} question
 * @param {{ isHidden?: boolean }} [options]
 */
async function ask(question, { isHidden = false } = {}) {
  let isMuted = false;
  const echo = new Writable({
    write: (chunk, _encoding, done) => {
      if (!isMuted) process.stdout.write(chunk);
      done();
    },
  });
  const reader = createInterface({ input: process.stdin, output: echo, terminal: true });
  // Without this, Ctrl+C would leave the question waiting.
  reader.on("SIGINT", () => process.exit(130));
  try {
    const answer = reader.question(question);
    isMuted = isHidden;
    return await answer;
  } finally {
    reader.close();
    if (isHidden) process.stdout.write("\n");
  }
}

/**
 * @param {string[]} args
 * @param {{ input?: string, accountId?: string }} [options]
 */
function wrangler(args, { input = "", accountId } = {}) {
  const result = spawnSync("npx", ["wrangler", ...args, ...CONFIG], {
    encoding: "utf8",
    input,
    env: { ...process.env, ...(accountId && { CLOUDFLARE_ACCOUNT_ID: accountId }) },
    shell: IS_WINDOWS,
  });
  return readWranglerAnswer(args, result);
}

function logIn() {
  try {
    execFileSync("npx", ["wrangler", "login"], { stdio: "inherit", shell: IS_WINDOWS });
  } catch {
    throw new Error("Signing in to Cloudflare didn't finish. The lines above say why.");
  }
}

/** @param {string} address */
function openPage(address) {
  const [command, ...args] = OPENERS[process.platform] ?? ["xdg-open"];
  // The address is printed too, so not opening is no problem.
  spawn(command, [...args, address], { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref();
}

try {
  checkComputer();
  await setUpServer({
    ask,
    say: console.log,
    openPage,
    wrangler,
    logIn,
    readCommit,
    makeSecret: () => randomBytes(48).toString("base64url"),
    fetcher: fetch,
    pause,
  });
} catch (error) {
  console.error(`\n${error instanceof Error ? error.message : error}`);
  console.error("\nFix that, then run `npm run setup` again. It goes on from where it stopped.");
  process.exitCode = 1;
}
