import { AuthorizationError, CimdFetchError } from "@cloudflare/workers-oauth-provider";
import { RuleError } from "./core/rule-error.js";
import { SCOPE, findDoorName, openOAuth } from "./doors/oauth.js";
import { askStore, openStore } from "./env.js";
import { writeAllowedPage, writeConsentPage, writeProblemPage } from "./pages/pages.js";
import { answerHtml } from "./responses.js";
import { CONTINUE_SETUP } from "./setup-steps.js";

/**
 * Where Claude's own websites ask for access to be sent. Claude Code runs on the person's computer
 * and has it sent there, so an app on that computer is let through to the question too. No other
 * website is, even by mistake.
 */
const CLAUDE_ORIGINS = ["https://claude.ai", "https://claude.com"];

const START_AGAIN =
  "Open setup, which shows whether Claude is connected. If it isn't, open the connector in Claude and select Connect again.";
const TO_SETUP = { label: CONTINUE_SETUP, href: "/setup" };

/** @typedef {import("./env.js").Env} Env */

/**
 * Asks someone who is signed in and has joined whether to let an app in.
 * @param {Request} request
 * @param {Env} env
 * @param {import("./core/people.js").Person} person
 */
export function showConsent(request, env, person) {
  return answerOAuthErrors(request, person, async () => {
    const oauth = openOAuth(env, new URL(request.url).origin);
    const authorization = await oauth.parseAuthRequest(request);
    const doorName = findDoorName(authorization.resource);
    const client = await oauth.describeConsent(authorization);
    if (doorName === null || !isAllowedClient(client)) {
      throw new RuleError(
        "unknown_app",
        "Only Claude, or an app on your own computer such as Claude Code, can be connected to the server.",
        "Add the server as a custom connector in Claude, and connect from there.",
      );
    }
    const consent = await oauth.beginConsent(authorization);
    const page = writeConsentPage(client, {
      handle: consent.handle,
      doorName,
      person,
      hostName: await openStore(env).readHostName(),
    });
    return answerHtml(request, page, { cookies: consent.headers.getSetCookie() });
  });
}

/** @param {import("@cloudflare/workers-oauth-provider").ConsentDescription} client */
function isAllowedClient({ redirectUri, redirectIsLoopback }) {
  return redirectIsLoopback || CLAUDE_ORIGINS.includes(new URL(redirectUri).origin);
}

/**
 * @param {Request} request
 * @param {URLSearchParams} form
 * @param {Env} env
 * @param {import("./core/people.js").Person} person
 */
export function finishConsent(request, form, env, person) {
  return answerOAuthErrors(request, person, async () => {
    const oauth = openOAuth(env, new URL(request.url).origin);
    const handle = String(form.get("handle"));
    if (form.get("decision") !== "approve") {
      const denied = await oauth.denyConsent(request, handle);
      const page = writeProblemPage(
        "Claude wasn't let in",
        {
          message: "You selected Deny, so nothing was connected.",
          next: "Nothing, if that's what you wanted. To connect it after all, go to setup.",
          link: TO_SETUP,
        },
        person,
      );
      return goBackToClaude(request, page, denied.redirectTo, denied.headers.getSetCookie());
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
    return goBackToClaude(
      request,
      writeAllowedPage(person),
      address,
      approved.headers.getSetCookie(),
    );
  });
}

/**
 * Sends the browser back to the app with a page that says what happened, not a bare redirect.
 * Claude may pass the browser on to its desktop app, and then this tab goes nowhere: the page stays
 * and says what to do next. A redirect would leave the form there instead, because browsers apply
 * the page's form-action to every redirect after a form, and a claude: address isn't in it.
 * @param {Request} request
 * @param {import("./pages/html.js").Page} page
 * @param {string} address
 * @param {string[]} [cookies]
 */
const goBackToClaude = (request, page, address, cookies = []) =>
  answerHtml(request, page, { cookies, refresh: { seconds: 0, address } });

/**
 * Sends a mistake back to the app once its address is known to be its own, and otherwise shows it
 * here.
 * @param {Request} request
 * @param {import("./core/people.js").Person} person
 * @param {() => Promise<Response>} run
 */
async function answerOAuthErrors(request, person, run) {
  try {
    return await run();
  } catch (error) {
    if (error instanceof AuthorizationError) {
      if (error.redirectTo) {
        const page = writeProblemPage(
          "Claude wasn't let in",
          {
            message: "Claude asked for something the server doesn't offer.",
            next: START_AGAIN,
            link: TO_SETUP,
          },
          person,
        );
        return goBackToClaude(request, page, error.redirectTo);
      }
      throw new RuleError(
        "bad_authorization",
        "That request to connect didn't work. It may have expired, been used already, or come from another browser.",
        START_AGAIN,
      );
    }
    if (error instanceof CimdFetchError) {
      throw new RuleError("bad_app", "That app could not be verified.", START_AGAIN);
    }
    throw error;
  }
}
