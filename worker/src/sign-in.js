import { RuleError } from "./core/rule-error.js";
import { LIMITS } from "./core/limits.js";
import {
  INVITATION_COOKIE,
  JOIN_COOKIE,
  SESSION_COOKIE,
  SIGN_IN_COOKIE,
  readCookie,
  writeCookie,
} from "./cookies.js";
import { openStore } from "./env.js";
import { beginGitHubSignIn, finishGitHubSignIn } from "./github-sign-in.js";
import { answerJoinLinkProblem } from "./join.js";
import { finishOfferSignIn } from "./link/offer-door.js";
import { redirectTo } from "./responses.js";

/** @typedef {import("./env.js").Env} Env */

/** Where someone signed in goes, unless they were on their way somewhere else. */
const MEMBER_START = "/conversations";

/**
 * A path on this server to go back to, or the member's own start for anything else.
 * @param {string | null} path
 * @param {string} origin
 */
export function readReturnPath(path, origin) {
  if (path === null || !URL.canParse(path, origin)) return MEMBER_START;
  const address = new URL(path, origin);
  if (address.origin !== origin || !path.startsWith("/")) return MEMBER_START;
  // A browser would read two slashes at the start as another website's address.
  return address.pathname.startsWith("//") ? MEMBER_START : address.pathname + address.search;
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
    purpose: "member",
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
  const { signInId, username, returnTo, isForLink } = await finishGitHubSignIn(
    env,
    { url, sealedAttempt: readCookie(request, SIGN_IN_COOKIE), now },
    fetcher,
  );
  // It proves only whose GitHub account it is, and never signs anyone in here.
  if (isForLink) return finishOfferSignIn(env, { signInId, username }, now);
  const store = openStore(env);
  const person = await store.findPersonBySignIn(signInId);
  if (person === null) return requestToJoin(request, env, { signInId, username });
  const token = await store.startWebSession(person.id, username);
  return redirectTo(readReturnPath(returnTo, url.origin), [
    writeCookie(SESSION_COOKIE, token, LIMITS.webSessionMs / 1000),
    writeCookie(SIGN_IN_COOKIE, "", 0),
    writeCookie(INVITATION_COOKIE, "", 0),
    writeCookie(JOIN_COOKIE, "", 0),
  ]);
}

/**
 * Asks the host to let someone in, or finds the request they made before, on any device. They aren't
 * signed in: their browser gets only a way to see what became of it.
 * @param {Request} request
 * @param {Env} env
 * @param {{ signInId: string, username: string }} account
 */
async function requestToJoin(request, env, account) {
  const token = readCookie(request, INVITATION_COOKIE);
  const answer = await openStore(env).askToJoin({ ...account, token });
  if (answer.isWaiting) {
    return redirectTo("/join", [
      writeCookie(JOIN_COOKIE, answer.statusToken, LIMITS.joinRequestMs / 1000),
      writeCookie(INVITATION_COOKIE, "", 0),
      writeCookie(SIGN_IN_COOKIE, "", 0),
    ]);
  }
  if (answer.state === "no_link") {
    throw new RuleError(
      "not_invited",
      "That GitHub account isn't invited here.",
      `Ask ${await openStore(env).readHostName()} for a link to join, and open it in this browser. If you have another account, sign in with that one.`,
    );
  }
  return answerJoinLinkProblem(request, env, answer.state);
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
