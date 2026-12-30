import {
  OFFER_ACCOUNT_COOKIE,
  OFFER_COOKIE,
  SIGN_IN_COOKIE,
  readCookie,
  writeCookie,
} from "../cookies.js";
import { RuleError } from "../core/rule-error.js";
import { askForOtherOwner, openStore } from "../env.js";
import { beginGitHubSignIn } from "../github-sign-in.js";
import {
  writeConfirmedOfferPage,
  writeGoneOfferPage,
  writeOfferPage,
  writeOfferSignInPage,
  writeRejectedOfferPage,
} from "../pages/offer-pages.js";
import { answerHtml, redirectTo } from "../responses.js";
import { openText, sealText } from "../server-keys.js";
import { writeFingerprint } from "./link-card.js";
import { LINK_LIMITS } from "./link-limits.js";

/**
 * Where the owner of another system confirms a link. They get no account here: their browser holds
 * the token that the host sent, and for half an hour, sealed, which GitHub account is theirs.
 * @typedef {import("../env.js").Env} Env
 * @typedef {import("./link-offers.js").Account} Account
 */

export const OFFER_PATH = "/link";
const SIGN_IN_PATH = `${OFFER_PATH}/sign-in`;
const CONFIRM_PATH = `${OFFER_PATH}/confirm`;
const REJECT_PATH = `${OFFER_PATH}/reject`;

const ACCOUNT_MS = 30 * 60_000;
const SIGN_IN_SECONDS = 600;

/** @param {Env} env */
const makeSeal = (env) => ({
  serverSecret: env.SERVER_SECRET,
  use: /** @type {const} */ ("link-account"),
  owner: "browser",
});

/**
 * The address that the host sends.
 * @param {string} origin
 * @param {string} token
 */
export const writeOfferAddress = (origin, token) =>
  `${origin}${OFFER_PATH}?${new URLSearchParams({ offer: token })}`;

/**
 * @param {Request} request
 * @param {Env} env
 * @param {number} now
 * @returns {Promise<Account | null>}
 */
async function readAccount(request, env, now) {
  const sealed = readCookie(request, OFFER_ACCOUNT_COOKIE);
  const opened = sealed === null ? null : await openText(sealed, makeSeal(env));
  if (opened === null) return null;
  const { signInId, username, expiresAt } = JSON.parse(opened);
  return expiresAt > now ? { signInId, username } : null;
}

/**
 * Answers the pages at `/link`, or gives null for another address.
 * @param {Request} request
 * @param {Env} env
 * @param {number} now
 */
export async function answerOffer(request, env, now) {
  const { pathname, origin, searchParams } = new URL(request.url);
  if (pathname === SIGN_IN_PATH) return beginOfferSignIn(origin, env, now);
  if (pathname !== OFFER_PATH) return null;
  const sent = searchParams.get("offer");
  if (sent !== null) return keepToken(sent);
  const token = readCookie(request, OFFER_COOKIE) ?? "";
  if (!(await askForOtherOwner(env, "hasOffer", { token }))) {
    return answerHtml(request, writeGoneOfferPage(), { status: 404 });
  }
  const hostName = await openStore(env).readHostName();
  const account = await readAccount(request, env, now);
  if (account === null) return answerHtml(request, writeOfferSignInPage(hostName, SIGN_IN_PATH));
  const { signInId } = account;
  const offer = await askForOtherOwner(env, "openOffer", { token, signInId });
  const page = offer.isConfirmedByOther
    ? writeConfirmedOfferPage(offer, hostName)
    : writeOfferPage(offer, { hostName, confirmPath: CONFIRM_PATH, rejectPath: REJECT_PATH });
  return answerHtml(request, page);
}

/**
 * Takes the token out of the address, so that the page with the form has nothing secret in its own.
 * One that can't be a token isn't put in a cookie.
 * @param {string} token
 */
function keepToken(token) {
  const kept = /^[A-Za-z0-9_-]{20,100}$/.test(token) ? token : "";
  const seconds = LINK_LIMITS.offerLifeMs / 1000;
  return redirectTo(OFFER_PATH, [writeCookie(OFFER_COOKIE, kept, seconds)]);
}

/**
 * @param {string} origin
 * @param {Env} env
 * @param {number} now
 */
async function beginOfferSignIn(origin, env, now) {
  const attempt = { origin, returnTo: OFFER_PATH, purpose: /** @type {const} */ ("link"), now };
  const { address, sealedAttempt } = await beginGitHubSignIn(env, attempt);
  return redirectTo(address, [writeCookie(SIGN_IN_COOKIE, sealedAttempt, SIGN_IN_SECONDS)]);
}

/**
 * @param {Env} env
 * @param {Account} account
 * @param {number} now
 */
export async function finishOfferSignIn(env, { signInId, username }, now) {
  const sealed = await sealText(
    JSON.stringify({ signInId, username, expiresAt: now + ACCOUNT_MS }),
    makeSeal(env),
  );
  return redirectTo(OFFER_PATH, [
    writeCookie(OFFER_ACCOUNT_COOKIE, sealed, ACCOUNT_MS / 1000),
    writeCookie(SIGN_IN_COOKIE, "", 0),
  ]);
}

/** @param {string} pathname */
export const isOfferForm = (pathname) => pathname === CONFIRM_PATH || pathname === REJECT_PATH;

/**
 * Answers the two buttons. Everything is checked again, whatever the page showed.
 * @param {Request} request
 * @param {URLSearchParams} form
 * @param {Env} env
 * @param {number} now
 */
export async function answerOfferForm(request, form, env, now) {
  const token = readCookie(request, OFFER_COOKIE) ?? "";
  const account = await readAccount(request, env, now);
  if (account === null) return redirectTo(OFFER_PATH);
  const { signInId } = account;
  const shownHash = form.get("shownHash") ?? "";
  if (new URL(request.url).pathname === REJECT_PATH) {
    await askForOtherOwner(env, "rejectOffer", { token, signInId, shownHash });
    const page = writeRejectedOfferPage(await openStore(env).readHostName());
    return answerHtml(request, page, { cookies: [writeCookie(OFFER_COOKIE, "", 0)] });
  }
  const { other } = await askForOtherOwner(env, "openOffer", { token, signInId });
  requireSameKey(form.get("key") ?? "", writeFingerprint(other.publicKey));
  await askForOtherOwner(env, "confirmOffer", { token, signInId, shownHash });
  return redirectTo(OFFER_PATH);
}

/**
 * The server compares the key that the other owner's system shows, because people skim long codes.
 * @param {string} typed
 * @param {string} fingerprint
 */
function requireSameKey(typed, fingerprint) {
  if (typed.replace(/\s/g, "").toLowerCase() === fingerprint.replaceAll(" ", "")) return;
  throw new RuleError(
    "other_key",
    "That isn't the key that the server got from your system's address. Nothing was confirmed.",
    "Copy the whole key from your system again. If it still doesn't fit, choose The keys don't match, because someone else may be answering at that address.",
  );
}
