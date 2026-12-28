import { RuleError } from "./core/rule-error.js";
import { LIMITS } from "./core/limits.js";
import { JOIN_COOKIE, SESSION_COOKIE, SIGN_IN_COOKIE, readCookie, writeCookie } from "./cookies.js";
import { openStore } from "./env.js";
import { beginGitHubSignIn, finishGitHubSignIn } from "./github-sign-in.js";
import { answerJoinLinkProblem } from "./join.js";
import { redirectTo } from "./responses.js";

/** @typedef {import("./env.js").Env} Env */

/**
 * A path on this server to go back to, or the front page for anything else.
 * @param {string | null} path
 * @param {string} origin
 */
export function readReturnPath(path, origin) {
  if (path === null || !URL.canParse(path, origin)) return "/";
  const address = new URL(path, origin);
  if (address.origin !== origin || !path.startsWith("/")) return "/";
  // A browser would read two slashes at the start as another website's address.
  return address.pathname.startsWith("//") ? "/" : address.pathname + address.search;
}

/**
 * @param {Request} request
 * @param {Env} env
 */
export async function findSignedInPerson(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  return token === null ? null : openStore(env).findWebSession(token);
}

/** @param {URL} url */
export const redirectToSignIn = (url) =>
  redirectTo(`/sign-in?${new URLSearchParams({ returnTo: url.pathname + url.search })}`);

/**
 * @param {URL} url
 * @param {Env} env
 * @param {number} now
 */
export async function beginSignIn(url, env, now) {
  const { address, sealedAttempt } = await beginGitHubSignIn(env, {
    origin: url.origin,
    returnTo: readReturnPath(url.searchParams.get("returnTo"), url.origin),
    joinToken: url.searchParams.get("link"),
    now,
  });
  return redirectTo(address, [writeCookie(SIGN_IN_COOKIE, sealedAttempt, 600)]);
}

/**
 * @param {Request} request
 * @param {Env} env
 * @param {number} now
 * @param {typeof fetch} fetcher
 */
export async function finishSignIn(request, env, now, fetcher) {
  const url = new URL(request.url);
  const { signInId, username, returnTo, joinToken } = await finishGitHubSignIn(
    env,
    { url, sealedAttempt: readCookie(request, SIGN_IN_COOKIE), now },
    fetcher,
  );
  const store = openStore(env);
  const person = await store.findPersonBySignIn(signInId);
  if (person === null && joinToken !== null) {
    return requestToJoin(env, { token: joinToken, signInId, username });
  }
  if (person === null) {
    throw new RuleError(
      "not_invited",
      "That GitHub account isn't invited here.",
      `Ask ${await store.readHostName()} to invite the GitHub username you just used, then sign in again. If you have another account, sign in with that one.`,
    );
  }
  const token = await store.startWebSession(person.id, username);
  return redirectTo(readReturnPath(returnTo, url.origin), [
    writeCookie(SESSION_COOKIE, token, LIMITS.webSessionMs / 1000),
    writeCookie(SIGN_IN_COOKIE, "", 0),
    writeCookie(JOIN_COOKIE, "", 0),
  ]);
}

/**
 * Asks the host to let someone in. They aren't signed in: their browser gets only a way to see what
 * became of it.
 * @param {Env} env
 * @param {{ token: string, signInId: string, username: string }} request
 */
async function requestToJoin(env, request) {
  const answer = await openStore(env).askToJoin(request);
  if (!answer.isWaiting) return answerJoinLinkProblem(env, answer.state);
  return redirectTo("/join", [
    writeCookie(JOIN_COOKIE, answer.statusToken, LIMITS.joinRequestMs / 1000),
    writeCookie(SIGN_IN_COOKIE, "", 0),
  ]);
}

/**
 * @param {Request} request
 * @param {Env} env
 */
export async function signOut(request, env) {
  const token = readCookie(request, SESSION_COOKIE);
  if (token !== null) await openStore(env).endWebSession(token);
  return redirectTo("/", [writeCookie(SESSION_COOKIE, "", 0)]);
}
