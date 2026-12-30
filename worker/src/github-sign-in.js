import { Buffer } from "node:buffer";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { RuleError } from "./core/rule-error.js";
import { openText, sealText } from "./server-keys.js";

// The only file that knows people sign in with GitHub. Another provider would replace it.

const SIGN_IN_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const USERNAME = /^[A-Za-z\d](?:[A-Za-z\d-]{0,38})$/;
const HEADERS = { Accept: "application/vnd.github+json", "User-Agent": "inter-account-agents" };

/**
 * GitHub's numeric id stays the same for life, while a username can be given up and taken by
 * someone else.
 * @param {string | number} id
 */
export const makeGitHubSignInId = (id) => `github:${id}`;

/**
 * Compares in the same time however much matches. Hashing first makes the lengths equal.
 * @param {string} one
 * @param {string} other
 */
const isSameSecret = (one, other) =>
  timingSafeEqual(
    createHash("sha256").update(one).digest(),
    createHash("sha256").update(other).digest(),
  );

/**
 * @param {import("./env.js").Env} env
 * @returns {{ serverSecret: string, use: "sign-in", owner: string }}
 */
const makeSeal = (env) => ({ serverSecret: env.SERVER_SECRET, use: "sign-in", owner: "browser" });

/**
 * Where to send a browser to sign in, and the sealed attempt it must bring back in a cookie.
 * @param {import("./env.js").Env} env
 * @param {{ origin: string, returnTo: string, purpose: "member" | "link", now: number }} attempt
 *   `purpose` says what the sign-in may be used for. It's sealed, so a browser can't change it.
 */
export async function beginGitHubSignIn(env, { origin, returnTo, purpose, now }) {
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const address = new URL("https://github.com/login/oauth/authorize");
  address.search = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: `${origin}/sign-in/callback`,
    state,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    prompt: "select_account",
  }).toString();
  const sealedAttempt = await sealText(
    JSON.stringify({ state, verifier, returnTo, purpose, expiresAt: now + SIGN_IN_MS }),
    makeSeal(env),
  );
  return { address: address.href, sealedAttempt };
}

/**
 * Checks a browser coming back from GitHub, and asks GitHub who it is.
 * @param {import("./env.js").Env} env
 * @param {{ url: URL, sealedAttempt: string | null, now: number }} callback
 * @param {typeof fetch} fetcher
 */
export async function finishGitHubSignIn(env, { url, sealedAttempt, now }, fetcher) {
  const opened = sealedAttempt === null ? null : await openText(sealedAttempt, makeSeal(env));
  const attempt = opened === null ? null : JSON.parse(opened);
  const code = url.searchParams.get("code");
  if (
    attempt === null ||
    attempt.expiresAt <= now ||
    !isSameSecret(attempt.state, url.searchParams.get("state") ?? "") ||
    code === null
  ) {
    throw new RuleError(
      "sign_in_failed",
      "That sign-in didn't finish or took too long.",
      "Sign in again, in the same browser from start to end.",
    );
  }
  const { access_token: token } = await readGitHubJson(
    fetcher("https://github.com/login/oauth/access_token", {
      method: "POST",
      headers: { ...HEADERS, Accept: "application/json" },
      body: new URLSearchParams({
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        code,
        redirect_uri: `${url.origin}/sign-in/callback`,
        code_verifier: attempt.verifier,
      }),
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  if (typeof token !== "string") throw makeGitHubError();
  // The token is used once, here, and never kept.
  const user = await readGitHubJson(
    fetcher("https://api.github.com/user", {
      headers: { ...HEADERS, Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    }),
  );
  return {
    ...readAccount(user),
    returnTo: /** @type {string} */ (attempt.returnTo),
    isForLink: attempt.purpose === "link",
  };
}

/**
 * Finds the account behind a username a host types, with the id that person will sign in with.
 * @param {import("./env.js").Env} env
 * @param {string} username
 * @param {typeof fetch} fetcher
 */
export async function findGitHubAccount(env, username, fetcher) {
  if (!USERNAME.test(username)) {
    throw new RuleError(
      "bad_username",
      "That isn't a GitHub username.",
      "Use the name at the end of their GitHub profile's address, after github.com/.",
    );
  }
  // GitHub allows 60 lookups an hour without the app's id and secret, counted by address, and this
  // server shares its address with everyone else's on Cloudflare. They go only to GitHub, which
  // made them.
  const app = Buffer.from(`${env.GITHUB_CLIENT_ID}:${env.GITHUB_CLIENT_SECRET}`).toString("base64");
  const response = await fetcher(`https://api.github.com/users/${username}`, {
    headers: { ...HEADERS, Authorization: `Basic ${app}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  }).catch(() => {
    throw makeGitHubError();
  });
  if (response.status === 404) {
    throw new RuleError(
      "unknown_username",
      `GitHub has no user called ${username}.`,
      "Check the spelling with them, then invite them again.",
    );
  }
  const user = await readGitHubJson(Promise.resolve(response));
  if (user.type !== "User") {
    throw new RuleError(
      "not_a_user",
      "That GitHub account isn't a person's.",
      "Ask the other person for their own GitHub username.",
    );
  }
  return readAccount(user);
}

/**
 * @param {any} user
 * @returns {{ signInId: string, username: string }}
 */
function readAccount(user) {
  const { id, login } = user ?? {};
  if (!Number.isSafeInteger(id) || id <= 0) throw makeGitHubError();
  if (typeof login !== "string" || !USERNAME.test(login)) throw makeGitHubError();
  return { signInId: makeGitHubSignInId(id), username: login };
}

/** @param {Promise<Response>} answer @returns {Promise<any>} */
async function readGitHubJson(answer) {
  try {
    const response = await answer;
    if (response.ok) return await response.json();
  } catch {
    // Reported below, like any other bad answer.
  }
  throw makeGitHubError();
}

function makeGitHubError() {
  return new RuleError(
    "github_failed",
    "GitHub didn't answer as expected.",
    "Try again in a minute. If it keeps failing, tell the person who runs the server.",
  );
}
