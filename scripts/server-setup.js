import { LIMITS } from "../worker/src/core/limits.js";
import { checkPlainText } from "../worker/src/core/plain-text.js";
import { RuleError } from "../worker/src/core/rule-error.js";
import { REPOSITORY } from "../worker/src/repository.js";
import { findSubdomain, registerSubdomain } from "./workers-subdomain.js";

const HEALTH_TRIES = 30;
const HEALTH_PAUSE_MS = 4000;

/**
 * Everything setup does outside itself, so tests can stand in for it. `wrangler` runs a command and
 * gives its output; `ask` with `isHidden` never shows what is typed.
 * @typedef {object} Tools
 * @property {(question: string, options?: { isHidden?: boolean }) => Promise<string>} ask
 * @property {(text: string) => void} say
 * @property {(address: string) => void} openPage
 * @property {(args: string[], options?: { input?: string, accountId?: string }) => string} wrangler
 * @property {() => void} logIn
 * @property {() => string} readCommit
 * @property {() => string} makeSecret
 * @property {typeof fetch} fetcher
 * @property {(milliseconds: number) => Promise<void>} pause
 *
 * @typedef {Pick<Tools, "ask" | "say" | "wrangler" | "logIn" | "fetcher">} CloudflareTools
 */

/**
 * GitHub's form for a new OAuth app, filled in.
 * @param {string} server
 */
export const writeGitHubAppLink = (server) =>
  `https://github.com/settings/applications/new?${new URLSearchParams({
    "oauth_application[name]": "Inter-Account Agents",
    "oauth_application[url]": REPOSITORY,
    "oauth_application[callback_url]": `${server}/sign-in/callback`,
  })}`;

/**
 * Asks until the answer is one that can work.
 * @param {Pick<Tools, "ask" | "say">} tools
 * @param {string} question
 * @param {{ pattern: RegExp, hint: string, isHidden?: boolean }} rule
 */
export async function askUntilValid({ ask, say }, question, { pattern, hint, isHidden = false }) {
  for (;;) {
    const answer = (await ask(question, { isHidden })).trim();
    if (pattern.test(answer)) return answer;
    say(hint);
  }
}

/** @param {CloudflareTools} tools */
export async function chooseAccount(tools) {
  const readAccounts = () => {
    const { loggedIn, accounts = [] } = JSON.parse(tools.wrangler(["whoami", "--json"]));
    return loggedIn ? /** @type {{ id: string, name: string }[]} */ (accounts) : null;
  };
  /** @type {ReturnType<typeof readAccounts>} */
  let accounts = null;
  try {
    accounts = readAccounts();
  } catch {
    // Wrangler fails this way when a sign-in it saved earlier has expired. Signing in again fixes
    // that, and the second try below reports anything else.
  }
  if (accounts === null) {
    tools.say("\nSign in to Cloudflare in the page that opens, and select Allow.");
    tools.logIn();
    accounts = readAccounts();
  }
  if (!accounts?.length) throw new Error("Cloudflare isn't signed in. Run this again to retry.");
  if (accounts.length === 1) return accounts[0].id;
  accounts.forEach(({ name }, index) => tools.say(`${index + 1}. ${name}`));
  const count = accounts.length;
  for (;;) {
    const choice = Number(
      await tools.ask("Which Cloudflare account should run the server? Number: "),
    );
    if (Number.isInteger(choice) && choice >= 1 && choice <= count) return accounts[choice - 1].id;
    tools.say(`Type a number from 1 to ${count}.`);
  }
}

/**
 * @param {CloudflareTools} tools
 * @param {string} accountId
 */
export async function chooseAddress(tools, accountId) {
  const { token } = JSON.parse(tools.wrangler(["auth", "token", "--json"]));
  const access = { accountId, token, fetcher: tools.fetcher };
  let subdomain = await findSubdomain(access);
  while (subdomain === null) {
    const wanted = await askUntilValid(
      tools,
      "\nPick a name for your Cloudflare addresses. Your server will be inter-account-agents.NAME.workers.dev. Name: ",
      {
        pattern: /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/,
        hint: "Use lowercase letters, numbers, and dashes.",
      },
    );
    const { problem, ...registered } = await registerSubdomain(access, wanted);
    subdomain = registered.subdomain;
    if (subdomain === null) {
      tools.say(
        `Cloudflare didn't give you that name: ${problem}\nIf it's taken, try another. If something else is wrong, press Ctrl+C, fix it, and run setup again.`,
      );
    }
  }
  return `https://inter-account-agents.${subdomain}.workers.dev`;
}

/**
 * The secrets the Worker already has. None when there is no Worker yet.
 * @param {Tools} tools
 * @param {string} accountId
 * @returns {string[]}
 */
function listSecrets(tools, accountId) {
  /** @type {string} */
  let answer;
  try {
    answer = tools.wrangler(["secret", "list", "--format", "json"], { accountId });
  } catch (error) {
    // Only this may count as empty: guessing here would replace a live server's secrets.
    if (/Worker "[^"]+" not found/.test(String(error))) return [];
    throw error;
  }
  return JSON.parse(answer).map((/** @type {{ name: string }} */ { name }) => name);
}

/**
 * The GitHub id of whoever will run the server. A typo can be someone else's username, and would
 * make them the host, so the person confirms the account.
 * @param {Tools} tools
 */
async function askWhoHosts(tools) {
  for (;;) {
    const username = await askUntilValid(tools, "\nYour GitHub username: ", {
      pattern: /^@?[A-Za-z\d][A-Za-z\d-]{0,38}$/,
      hint: "That isn't a GitHub username. It's in your profile's address, after github.com/.",
    });
    const response = await tools
      .fetcher(`https://api.github.com/users/${username.replace("@", "")}`, {
        headers: { "User-Agent": "inter-account-agents" },
      })
      .catch(() => null);
    const user = /** @type {any} */ (await response?.json().catch(() => null));
    if (response?.ok && Number.isSafeInteger(user?.id) && user.type === "User") {
      tools.say(`GitHub has this account: https://github.com/${user.login}`);
      const answer = await tools.ask("Is that you? It will run the server. (y/n) ");
      if (/^y(es)?$/i.test(answer.trim())) return String(user.id);
      continue;
    }
    tools.say(
      response?.status === 404
        ? "GitHub has no user with that name. Check the spelling."
        : "GitHub didn't answer. Check your internet connection, wait a minute, then try again.",
    );
  }
}

/**
 * Asks for a name the server will take. It checks the name each time it starts, so one it refuses
 * would keep it from starting.
 * @param {Tools} tools
 */
async function askHostName(tools) {
  for (;;) {
    const name = await tools.ask(
      "What your friends call you. Everyone is told that this person's account can technically read everything on the server: ",
    );
    try {
      return checkPlainText(name, {
        name: "name",
        maxLength: LIMITS.nameLength,
        isOneLine: true,
      });
    } catch (error) {
      if (!(error instanceof RuleError)) throw error;
      tools.say(`${error.message} ${error.next}`);
    }
  }
}

/**
 * Asks for the secrets that are missing. One that is already set stays, since replacing
 * SERVER_SECRET would cut off every background Claude.
 * @param {Tools} tools
 * @param {string} server
 * @param {string[]} existing
 */
async function collectSecrets(tools, server, existing) {
  const isMissing = (/** @type {string} */ name) => !existing.includes(name);
  /** @type {Record<string, string>} */
  const secrets = {};
  if (isMissing("HOST_GITHUB_ID")) secrets.HOST_GITHUB_ID = await askWhoHosts(tools);
  if (isMissing("HOST_NAME")) {
    secrets.HOST_NAME = await askHostName(tools);
  }
  if (isMissing("GITHUB_CLIENT_ID") || isMissing("GITHUB_CLIENT_SECRET")) {
    const link = writeGitHubAppLink(server);
    tools.say(
      [
        "\nA GitHub page opens with a form that's already filled in. There:",
        "1. Untick Allow wildcard matching.",
        "2. Select Register application.",
        "3. Select Generate a new client secret, and leave that page open.",
        `If it doesn't open: ${link}`,
      ].join("\n"),
    );
    tools.openPage(link);
    secrets.GITHUB_CLIENT_ID = await askUntilValid(tools, "\nPaste the Client ID: ", {
      pattern: /^[A-Za-z0-9._-]{10,60}$/,
      hint: "That doesn't look like a Client ID. It's on the page of the app you registered.",
    });
    secrets.GITHUB_CLIENT_SECRET = await askUntilValid(
      tools,
      "Paste the client secret. It won't show here: ",
      {
        pattern: /^[A-Za-z0-9_-]{30,}$/,
        hint: "That doesn't look like a client secret. Copy the long one GitHub shows once.",
        isHidden: true,
      },
    );
  }
  if (isMissing("SERVER_SECRET")) secrets.SERVER_SECRET = tools.makeSecret();
  return secrets;
}

/**
 * @param {Tools} tools
 * @param {string} server
 */
async function isAnswering({ fetcher, pause }, server) {
  for (let tries = 0; tries < HEALTH_TRIES; tries += 1) {
    const response = await fetcher(`${server}/health`).catch(() => null);
    if (response?.ok) return true;
    await pause(HEALTH_PAUSE_MS);
  }
  return false;
}

/**
 * Puts the server online, asking only for what it can't find out. It is safe to run again: it goes
 * on from where it stopped, and never replaces a secret that is set.
 * @param {Tools} tools
 */
export async function setUpServer(tools) {
  const commit = tools.readCommit();
  const accountId = await chooseAccount(tools);
  const server = await chooseAddress(tools, accountId);
  const existing = listSecrets(tools, accountId);
  const secrets = await collectSecrets(tools, server, existing);
  if (Object.keys(secrets).length > 0) {
    tools.say("\nSending the secrets to Cloudflare...");
    // Through a pipe, so they never touch the disk, the command line, or the screen.
    tools.wrangler(["secret", "bulk"], { accountId, input: JSON.stringify(secrets) });
  }
  tools.say("Putting the server online...");
  tools.wrangler(["deploy", "--tag", commit.slice(0, 12), "--message", commit], { accountId });
  if (!(await isAnswering(tools, server))) {
    throw new Error(
      `The server is deployed but doesn't answer yet. A new address can take a few minutes. Open ${server} in five minutes. If it still doesn't answer, run this again.`,
    );
  }
  tools.say(
    `\nYour server is online at ${server}\nNext: sign in there. It shows you each step from here, starting with your own Claude.`,
  );
  tools.openPage(server);
}
