import { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import { RuleError } from "./core/rule-error.js";
import { SCOPE, findDoorName, openOAuth } from "./doors/oauth.js";
import { askStore, openStore } from "./env.js";
import { writeConsentPage } from "./pages/pages.js";
import { answerHtml, redirectTo } from "./responses.js";

/** Where Claude's apps ask for access to be sent. Nothing else can be let in, even by mistake. */
const CLAUDE_ORIGINS = ["https://claude.ai", "https://claude.com"];

const START_AGAIN = "In Claude, open the connector and select Connect to start again.";

/** @typedef {import("./env.js").Env} Env */

/**
 * Asks someone who is signed in and has joined whether to let an app in.
 * @param {Request} request
 * @param {Env} env
 * @param {import("./core/people.js").Person} person
 */
export function showConsent(request, env, person) {
  return answerOAuthErrors(async () => {
    const oauth = openOAuth(env, new URL(request.url).origin);
    const authorization = await oauth.parseAuthRequest(request);
    const doorName = findDoorName(authorization.resource);
    const client = await oauth.describeConsent(authorization);
    if (doorName === null || !isAllowedClient(client)) {
      throw new RuleError(
        "unknown_app",
        "Only Claude can be connected to this server.",
        "Add this server as a custom connector in Claude, and connect from there.",
      );
    }
    const consent = await oauth.beginConsent(authorization);
    const page = writeConsentPage(client, {
      handle: consent.handle,
      doorName,
      person,
      hostName: await openStore(env).readHostName(),
    });
    return answerHtml(page, {
      cookies: consent.headers.getSetCookie(),
      // Chrome applies form-action to every redirect that follows the form, too.
      formTargets: [new URL(client.redirectUri).origin, ...CLAUDE_ORIGINS],
    });
  });
}

/** @param {import("@cloudflare/workers-oauth-provider").ConsentDescription} client */
function isAllowedClient({ redirectUri, redirectIsLoopback }) {
  return redirectIsLoopback || CLAUDE_ORIGINS.includes(new URL(redirectUri).origin);
}

/**
 * @param {Request} request
 * @param {FormData} form
 * @param {Env} env
 * @param {import("./core/people.js").Person} person
 */
export function finishConsent(request, form, env, person) {
  return answerOAuthErrors(async () => {
    const oauth = openOAuth(env, new URL(request.url).origin);
    const handle = String(form.get("handle"));
    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(request, handle);
      return redirectTo(denied.redirectTo, denied.headers.getSetCookie());
    }
    const approved = await oauth.approveConsent(request, handle, {
      scope: [SCOPE, "offline_access"],
    });
    const { redirectTo: address } = await oauth.completeAuthorization({
      request: approved.request,
      userId: person.id,
      metadata: {},
      scope: approved.request.scope,
      props: { personId: person.id },
    });
    const door = findDoorName(approved.request.resource);
    if (door !== null) {
      await askStore(env, { personId: person.id, via: "page" }, "saveConnection", { door });
    }
    return redirectTo(address, approved.headers.getSetCookie());
  });
}

/**
 * Sends a mistake back to the app once its address is known to be its own, and otherwise shows it
 * here.
 * @param {() => Promise<Response>} run
 */
async function answerOAuthErrors(run) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AuthorizationError) {
      if (error.redirectTo) return redirectTo(error.redirectTo);
      throw new RuleError("bad_authorization", error.description, START_AGAIN);
    }
    if (error instanceof CimdFetchError) {
      throw new RuleError("bad_app", "That app could not be verified.", START_AGAIN);
    }
    throw error;
  }
}
