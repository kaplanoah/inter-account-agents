import { askUntilValid, chooseAccount, chooseAddress } from "./server-setup.js";

const API = "https://api.cloudflare.com/client/v4";
const REQUEST_TIMEOUT_MS = 30_000;
const TOKENS_PAGE = "https://dash.cloudflare.com/?to=/:account/api-tokens";

/**
 * Everything this does outside itself, so tests can stand in for it. `github` runs GitHub's command
 * line tool with some input, and gives its output. `repository` is the one this copy came from, and
 * `linkedRepository` the address where the website says its code is.
 * @typedef {import("./server-setup.js").CloudflareTools & { openPage: (address: string) => void, github: (args: string[], input?: string) => string, repository: string, linkedRepository: string }} Tools
 */

/**
 * The repository, once it's sure this person may change it, the website links to it, and only `main`
 * can use the secrets.
 * @param {Tools} tools
 * @returns {string}
 */
function findRepository({ github, repository, linkedRepository }) {
  let answer;
  try {
    answer = github(["repo", "view", repository, "--json", "nameWithOwner,viewerPermission"]);
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : error}\nThis needs GitHub's command line tool, signed in. Install it from https://cli.github.com, then run: gh auth login`,
      { cause: error },
    );
  }
  const { nameWithOwner: name, viewerPermission: permission } = JSON.parse(answer);
  if (permission !== "ADMIN") {
    throw new Error(
      `Only an owner of ${name} can do this. To run your own version, fork it and run this in your fork's copy.`,
    );
  }
  // Changes merged here get commits that no other repository has, so links there would break, and
  // friends couldn't check the server.
  const address = `https://github.com/${name}`;
  if (linkedRepository.toLowerCase() !== address.toLowerCase()) {
    throw new Error(
      `Your server's pages would link to ${linkedRepository}, not to your code. In worker/src/repository.js, set REPOSITORY to "${address}", and get that change into main.`,
    );
  }
  let branches = [];
  try {
    const policies = JSON.parse(
      github(["api", `repos/${name}/environments/production/deployment-branch-policies`]),
    );
    branches = policies.branch_policies.map(
      (/** @type {{ name: string }} */ policy) => policy.name,
    );
  } catch {
    // Without that environment, any branch could read the token. Reported below.
  }
  if (branches.join() !== "main") {
    throw new Error(
      "GitHub isn't set up to keep the token for `main` only. Run: npm run settings -- --apply",
    );
  }
  return name;
}

/**
 * What is wrong with a Cloudflare token, or null when it works.
 * @param {typeof fetch} fetcher
 * @param {string} accountId
 * @param {string} token
 * @returns {Promise<string | null>}
 */
async function findTokenProblem(fetcher, accountId, token) {
  const response = await fetcher(`${API}/accounts/${accountId}/tokens/verify`, {
    headers: { Authorization: `Bearer ${token}` },
    redirect: "error",
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  }).catch(() => null);
  if (response === null) return "Cloudflare didn't answer. Check your internet connection.";
  const answer = /** @type {any} */ (await response.json().catch(() => null));
  if (answer?.success === true && answer.result?.status === "active") return null;
  return "Cloudflare doesn't accept that token. Copy it again, or make another on the same page.";
}

/**
 * @param {Tools} tools
 * @param {string} accountId
 */
async function askForToken(tools, accountId) {
  tools.say(
    [
      "\nA Cloudflare page opens. Make a token there that can update this one Worker and nothing else:",
      "1. Select Create token.",
      "2. Name: inter-account-agents deploy",
      "3. Permission policies: Start from scratch.",
      "4. Scope: Specified Workers, then inter-account-agents.",
      "5. Individual Workers: Editor.",
      "6. Token expiration: 1 year.",
      "7. Create it, and leave the page with the token open.",
      `If it doesn't open: ${TOKENS_PAGE}`,
    ].join("\n"),
  );
  tools.openPage(TOKENS_PAGE);
  for (;;) {
    const token = await askUntilValid(tools, "\nPaste the token. It won't show here: ", {
      pattern: /^[A-Za-z0-9_-]{30,}$/,
      hint: "That doesn't look like a token. Copy the long one Cloudflare shows once.",
      isHidden: true,
    });
    const problem = await findTokenProblem(tools.fetcher, accountId, token);
    if (problem === null) return token;
    tools.say(problem);
  }
}

/**
 * Turns on deploys from GitHub, and starts the first. It is safe to run again, which also replaces
 * the token.
 * @param {Tools} tools
 */
export async function setUpDeploys(tools) {
  const repository = findRepository(tools);
  const accountId = await chooseAccount(tools);
  const server = await chooseAddress(tools, accountId);
  const secrets = {
    CLOUDFLARE_API_TOKEN: await askForToken(tools, accountId),
    CLOUDFLARE_ACCOUNT_ID: accountId,
    SITE_URL: server,
  };
  tools.say("\nGiving GitHub the token, for deploys from `main` only...");
  for (const [name, value] of Object.entries(secrets)) {
    // As input, so no value is in the list of running programs.
    tools.github(["secret", "set", name, "--env", "production", "--repo", repository], value);
  }
  tools.github([
    ...["variable", "set", "DEPLOY_TO_CLOUDFLARE"],
    ...["--body", "true", "--repo", repository],
  ]);
  tools.github(["workflow", "run", "ci.yml", "--ref", "main", "--repo", repository]);
  const runs = `https://github.com/${repository}/actions/workflows/ci.yml`;
  tools.say(
    `\nDone. GitHub is putting the newest version on your server now, which takes a few minutes. From here on, every change merged into main goes live by itself.\nWatch it: ${runs}`,
  );
  tools.openPage(runs);
}
