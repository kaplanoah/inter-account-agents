import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { findMissingPrerequisite } from "./setup-prerequisites.js";
import { readToolAnswer, readWranglerAnswer } from "./tool-answers.js";

const CONFIG = ["--config", "worker/wrangler.toml"];
const OPENERS = /** @type {Record<string, string[]>} */ ({
  darwin: ["open"],
  win32: ["rundll32", "url.dll,FileProtocolHandler"],
});

const IS_WINDOWS = process.platform === "win32";

/** Stops with a way to fix it when this computer lacks something setup needs. */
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

/**
 * @param {string} question
 * @param {{ isHidden?: boolean }} [options]
 */
export async function ask(question, { isHidden = false } = {}) {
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
 * Windows starts npx through a shell, which would run part of an argument as a command, so nothing
 * a person typed may be in `args`. It goes in `input`.
 * @param {string[]} args
 * @param {{ input?: string, accountId?: string }} [options]
 */
export function wrangler(args, { input = "", accountId } = {}) {
  const result = spawnSync("npx", ["wrangler", ...args, ...CONFIG], {
    encoding: "utf8",
    input,
    env: { ...process.env, ...(accountId && { CLOUDFLARE_ACCOUNT_ID: accountId }) },
    shell: IS_WINDOWS,
  });
  return readWranglerAnswer(args, result);
}

export function logIn() {
  try {
    execFileSync("npx", ["wrangler", "login"], { stdio: "inherit", shell: IS_WINDOWS });
  } catch {
    throw new Error("Signing in to Cloudflare didn't finish. The lines above say why.");
  }
}

/** @param {string} address */
export function openPage(address) {
  const [command, ...args] = OPENERS[process.platform] ?? ["xdg-open"];
  // The address is printed too, so not opening is no problem.
  spawn(command, [...args, address], { stdio: "ignore", detached: true })
    .on("error", () => {})
    .unref();
}

/**
 * Runs GitHub's own command line tool, which is signed in as the person.
 * @param {string[]} args
 * @param {string} [input]
 */
export function runGitHubTool(args, input = "") {
  return readToolAnswer("gh", args, spawnSync("gh", args, { encoding: "utf8", input }));
}

/**
 * Runs setup, and says what to do when it stops.
 * @param {string} command
 * @param {() => Promise<void>} run
 */
export async function runSetup(command, run) {
  try {
    checkComputer();
    await run();
  } catch (error) {
    console.error(`\n${error instanceof Error ? error.message : error}`);
    console.error(`\nFix that, then run \`${command}\` again. It goes on from where it stopped.`);
    process.exitCode = 1;
  }
}
