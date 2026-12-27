import { runAction } from "./actions.js";
import { finishConsent, showConsent } from "./authorize.js";
import { RuleError } from "./core/rule-error.js";
import { DOORS, answerDoor, answerOAuth } from "./doors/oauth.js";
import { askStore, openStore } from "./env.js";
import { makeTimeWriter } from "./pages/html.js";
import {
  writeBriefPage,
  writeConversationPage,
  writeHomePage,
  writeJoinPage,
  writePeoplePage,
  writeProblemPage,
  writeSettingsPage,
  writeWelcomePage,
} from "./pages/pages.js";
import { answerHtml, answerJson, answerText, redirectTo } from "./responses.js";
import {
  beginSignIn,
  findSignedInPerson,
  finishSignIn,
  redirectToSignIn,
  signOut,
} from "./sign-in.js";

const MAX_FORM_BYTES = 64 * 1024;

/**
 * @typedef {import("./env.js").Env} Env
 * @typedef {import("./core/people.js").Person} Person
 * @typedef {{ now: number, fetcher: typeof fetch, executionContext: any }} Surroundings
 */

/**
 * Decides which part of the server answers a request.
 * @param {Request} request
 * @param {Env} env
 * @param {Surroundings} surroundings
 * @returns {Promise<Response>}
 */
export async function answerRequest(request, env, surroundings) {
  const { pathname } = new URL(request.url);
  if (pathname === "/health") return answerHealth(request);
  if (pathname === "/oauth/token" || pathname.startsWith("/.well-known/")) {
    return answerDiscoveryOrToken(request, env, surroundings.executionContext);
  }
  for (const name of /** @type {const} */ (["chat", "background"])) {
    if (pathname === DOORS[name].path) {
      return answerDoor(name, request, env, surroundings.executionContext);
    }
  }
  try {
    return await answerWebsite(request, env, surroundings);
  } catch (error) {
    if (!(error instanceof RuleError)) throw error;
    const status = error.code === "not_found" ? 404 : 400;
    return answerHtml(writeProblemPage("That didn't work", error.message), { status });
  }
}

/** @param {Request} request */
function answerHealth(request) {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return answerText("This address only answers GET requests.", 405, { Allow: "GET, HEAD" });
  }
  return answerJson({ ok: true });
}

/**
 * Each door publishes how to sign in to it; everything else about signing in is the authorization
 * server's.
 * @param {Request} request
 * @param {Env} env
 * @param {any} executionContext
 */
function answerDiscoveryOrToken(request, env, executionContext) {
  const { pathname } = new URL(request.url);
  for (const name of /** @type {const} */ (["chat", "background"])) {
    if (pathname === `/.well-known/oauth-protected-resource${DOORS[name].path}`) {
      return answerDoor(name, request, env, executionContext);
    }
  }
  return answerOAuth(request, env, executionContext);
}

/**
 * @param {Request} request
 * @param {Env} env
 * @param {Surroundings} surroundings
 */
async function answerWebsite(request, env, surroundings) {
  const url = new URL(request.url);
  if (request.method === "POST") return answerForm(request, env, surroundings);
  if (request.method !== "GET") {
    return answerText("This address doesn't answer that kind of request.", 405, {
      Allow: "GET, POST",
    });
  }
  if (url.pathname === "/sign-in") return beginSignIn(url, env, surroundings.now);
  if (url.pathname === "/sign-in/callback") {
    return finishSignIn(request, env, surroundings.now, surroundings.fetcher);
  }
  const person = await findSignedInPerson(request, env);
  if (person === null) {
    if (url.pathname !== "/") return redirectToSignIn(url);
    return answerHtml(writeWelcomePage(await openStore(env).readHostName()));
  }
  if (person.status !== "active") {
    const hostName = await openStore(env).readHostName();
    return answerHtml(writeJoinPage(person.name, hostName, url.pathname + url.search));
  }
  if (url.pathname === "/authorize") return showConsent(request, env, person);
  const page = await writeMemberPage(request, env, person);
  if (page !== null) return answerHtml(page);
  const missing = writeProblemPage("Nothing here", "There's no page at this address.", person);
  return answerHtml(missing, { status: 404 });
}

/**
 * @param {Request} request
 * @param {Env} env
 * @param {Person} person
 */
async function writeMemberPage(request, env, person) {
  const { pathname, origin } = new URL(request.url);
  const actor = { personId: person.id, via: /** @type {const} */ ("page") };
  const { timezone = "UTC" } = /** @type {{ cf?: { timezone?: string } }} */ (request).cf ?? {};
  const writeTime = makeTimeWriter(timezone);
  const [, section, id, ...rest] = pathname.split("/");
  if (rest.length > 0) return null;
  if (id !== undefined) {
    if (section === "briefs") {
      return writeBriefPage(
        await askStore(env, actor, "readBrief", { briefId: id }),
        person,
        writeTime,
      );
    }
    if (section === "conversations") {
      const conversation = await askStore(env, actor, "readConversation", { conversationId: id });
      return writeConversationPage(conversation, person, writeTime);
    }
    return null;
  }
  if (section === "people") {
    const people = await askStore(env, actor, "listEveryone");
    const { isServerPaused } = await askStore(env, actor, "readOverview");
    return writePeoplePage(people, person, { isServerPaused, origin });
  }
  if (section === "settings") {
    return writeSettingsPage(await askStore(env, actor, "readOverview"), origin);
  }
  return section === "" ? writeHomePage(await askStore(env, actor, "readOverview")) : null;
}

/**
 * Answers a form, but only one sent from this server's own pages by someone signed in.
 * @param {Request} request
 * @param {Env} env
 * @param {Surroundings} surroundings
 */
async function answerForm(request, env, { fetcher }) {
  const { pathname, origin } = new URL(request.url);
  if (request.headers.get("Origin") !== origin) {
    throw new RuleError("wrong_origin", "That form didn't come from this website.");
  }
  if (pathname === "/do/sign-out") return signOut(request, env);
  const person = await findSignedInPerson(request, env);
  if (person === null) return redirectTo("/sign-in");
  const form = await readForm(request);
  if (pathname === "/authorize") {
    if (person.status !== "active") return redirectTo("/");
    return finishConsent(request, form, env, person);
  }
  const name = pathname.startsWith("/do/") ? pathname.slice("/do/".length) : "";
  const next = await runAction(name, form, { env, origin, person, fetcher });
  if (next === null) throw new RuleError("not_found", "There's no such button.");
  return redirectTo(next);
}

/** @param {Request} request */
async function readForm(request) {
  const type = request.headers.get("Content-Type") ?? "";
  if (!type.startsWith("application/x-www-form-urlencoded")) {
    throw new RuleError("bad_form", "That form couldn't be read.");
  }
  if (Number(request.headers.get("Content-Length") ?? 0) > MAX_FORM_BYTES) {
    throw new RuleError("bad_form", "That form is too large.");
  }
  return request.formData();
}
