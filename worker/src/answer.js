import { runAction } from "./actions.js";
import { finishConsent, showConsent } from "./authorize.js";
import { RuleError } from "./core/rule-error.js";
import { DOORS, answerDoor, answerOAuth } from "./doors/oauth.js";
import { askAboutSystems, askStore } from "./env.js";
import { answerFront, answerJoin, findVisitorStage } from "./join.js";
import { CARD_PATH } from "./link/link-card.js";
import { answerCard, answerLink } from "./link/link-door.js";
import { OFFER_PATH, answerOffer, answerOfferForm, isOfferForm } from "./link/offer-door.js";
import { LINK_PATH, readOwnSystem } from "./link/own-system.js";
import { linkToFile } from "./repository.js";
import { writeAgentPage } from "./pages/agent-page.js";
import { makeTimeWriter } from "./pages/html.js";
import { writeInstructionsPage } from "./pages/instructions-page.js";
import { writeThreadPage } from "./pages/thread-page.js";
import { writeSystemPage, writeSystemsPage } from "./pages/system-pages.js";
import {
  writeActionPage,
  writeBriefPage,
  writeConversationPage,
  writeConversationListPage,
  writeJoinPage,
  writePeoplePage,
  writeProblemPage,
  writeSettingsPage,
  writeSetupPage,
} from "./pages/pages.js";
import { logProblem } from "./problem-log.js";
import { readBody } from "./request-body.js";
import { answerPublicFile, answerHtml, answerText, isReading, redirectTo } from "./responses.js";
import { answerHealth, readServerFacts } from "./server-facts.js";
import {
  CONNECT_TASK_PATH,
  CONTINUE_SETUP,
  isIntroducingConnectors,
  isWaitingElsewhere,
} from "./setup-steps.js";
import {
  beginSignIn,
  findSignedInPerson,
  finishSignIn,
  redirectToSignIn,
  signOut,
} from "./sign-in.js";
import { readTimeZone } from "./time-zone.js";

const MAX_FORM_BYTES = 64 * 1024;
const TOO_LARGE = "Send at most 64 KB.";

/**
 * @typedef {import("./env.js").Env} Env
 * @typedef {import("./core/people.js").Person} Person
 * @typedef {{ now: number, fetcher: typeof fetch, executionContext: any, publicFiles: Map<string, Uint8Array<ArrayBuffer>> }} Surroundings
 */

/**
 * Decides which part of the server answers a request.
 * @param {Request} request
 * @param {Env} env
 * @param {Surroundings} surroundings
 * @returns {Promise<Response>}
 */
export async function answerRequest(request, env, surroundings) {
  const refusal = refusePlainHttp(request);
  if (refusal !== null) return refusal;
  try {
    const answer = await answerApp(request, env, surroundings.executionContext);
    if (answer !== null) return answer;
  } catch (error) {
    logProblem("Answering an app failed", error);
    return answerText("The server hit a problem it didn't expect. Try again in a minute.", 500);
  }
  try {
    return await answerWebsite(request, env, surroundings);
  } catch (error) {
    return answerProblem(request, env, error);
  }
}

/**
 * Answers the addresses that apps use, or gives null for one of the website's.
 * @param {Request} request
 * @param {Env} env
 * @param {any} executionContext
 */
async function answerApp(request, env, executionContext) {
  const { pathname } = new URL(request.url);
  if (pathname === "/health") return answerHealth(request, env);
  if (pathname === LINK_PATH) return answerLink(request, env);
  if (pathname === CARD_PATH) return answerCard(request, env);
  if (pathname === "/oauth/token") return answerToken(request, env, executionContext);
  if (pathname.startsWith("/.well-known/")) {
    return answerDiscovery(request, env, executionContext);
  }
  const name = /** @type {const} */ (["chat", "background"]).find(
    (door) => pathname === DOORS[door].path,
  );
  return name === undefined ? null : answerDoor(name, request, env, executionContext);
}

/** Where each problem is put right, when that isn't a page for everyone. @type {Record<string, { label: string, href: string }>} */
const WAYS_ON = {
  sign_in_failed: { label: "Sign in again", href: "/sign-in" },
  not_invited: { label: "Sign in again", href: "/sign-in" },
  other_account: { label: "Use another GitHub account", href: `${OFFER_PATH}/sign-in` },
  other_key: { label: "Back to the two keys", href: OFFER_PATH },
  offer_changed: { label: "Start again", href: "/" },
  bad_fire_url: { label: "Connect the task", href: CONNECT_TASK_PATH },
  own_switch: { label: "Go to Conversations", href: "/conversations" },
  server_switch: { label: "Go to People", href: "/people" },
  bad_key: { label: "Connect the task", href: CONNECT_TASK_PATH },
  ...Object.fromEntries(
    ["no_task", "hourly_limit", "daily_limit", "bad_authorization", "bad_app", "unknown_app"].map(
      (code) => [code, { label: CONTINUE_SETUP, href: "/setup" }],
    ),
  ),
  ...Object.fromEntries(
    [
      "bad_username",
      "unknown_username",
      "not_a_user",
      "name_taken",
      "already_invited",
      "host_stays",
      "too_many_links",
      "request_gone",
    ].map((code) => [code, { label: "Back to People", href: "/people" }]),
  ),
  ...Object.fromEntries(
    [
      "bad_link_address",
      "bad_card",
      "too_many_offers",
      "too_many_systems",
      "own_system",
      "key_taken",
      "link_name_taken",
      "other_owner",
      "system_not_found",
      "not_confirmed_yet",
      "own_key_changed",
      "link_unreadable",
      "link_not_usable",
      "link_paused",
    ].map((code) => [code, { label: "Back to linked systems", href: "/systems" }]),
  ),
};

/** @param {Person | null} person */
const findStartPage = (person) =>
  person?.status === "active"
    ? { label: "Go to your conversations", href: "/conversations" }
    : { label: "Go to the home page", href: "/" };

/**
 * @param {Request} request
 * @param {Env} env
 * @param {unknown} error
 */
async function answerProblem(request, env, error) {
  // Only for the menu, so the problem is still reported when this fails too.
  const person = await findSignedInPerson(request, env).catch(() => null);
  if (error instanceof RuleError) {
    const { code, message, next } = error;
    const link = WAYS_ON[code] ?? findStartPage(person);
    const status = code === "not_found" || code === "system_not_found" ? 404 : 400;
    const page = writeProblemPage("That didn't work", { message, next, link }, person);
    return answerHtml(request, page, { status });
  }
  logProblem("Answering a page failed", error);
  const page = writeProblemPage(
    "Something broke",
    {
      message: "The server hit a problem it didn't expect. It isn't something you did.",
      next: "Try again in a minute. If it keeps happening, tell the person who runs the server.",
      link: findStartPage(person),
    },
    person,
  );
  return answerHtml(request, page, { status: 500 });
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Answers a request sent over plain HTTP, whose contents anyone on the way could have read, or
 * gives null for one that came safely. Local development has no HTTPS.
 * @param {Request} request
 */
function refusePlainHttp(request) {
  const url = new URL(request.url);
  if (url.protocol !== "http:" || LOCAL_HOSTS.has(url.hostname)) return null;
  if (!isReading(request)) {
    return answerText("Send this again to the same address, starting with https://.", 403);
  }
  url.protocol = "https:";
  return answerText("This page is at the same address, starting with https://.", 308, {
    Location: url.href,
  });
}

/**
 * Gives an app its token. Anyone can call this, and the sign-in library reads a body of any size.
 * @param {Request} request
 * @param {Env} env
 * @param {any} executionContext
 */
async function answerToken(request, env, executionContext) {
  if (request.method !== "POST") return answerOAuth(request, env, executionContext);
  const body = await readBody(request, MAX_FORM_BYTES);
  if (body === null) return answerText(TOO_LARGE, 413);
  return answerOAuth(new Request(request, { body }), env, executionContext);
}

/**
 * Each door publishes how to sign in to it; everything else about signing in is the authorization
 * server's.
 * @param {Request} request
 * @param {Env} env
 * @param {any} executionContext
 */
function answerDiscovery(request, env, executionContext) {
  const { pathname } = new URL(request.url);
  for (const name of /** @type {const} */ (["chat", "background"])) {
    if (pathname === `/.well-known/oauth-protected-resource${DOORS[name].path}`) {
      return answerDoor(name, request, env, executionContext);
    }
  }
  return answerOAuth(request, env, executionContext);
}

/** The documents are only on GitHub, so what the server promises can't differ from its code. */
const DOCUMENTS = new Map([
  ["/privacy", "docs/privacy.md"],
  ["/security", "docs/security.md"],
]);

/**
 * @param {Request} request
 * @param {Env} env
 * @returns {import("./setup-steps.js").Site}
 */
const describeSite = (request, env) => ({
  origin: new URL(request.url).origin,
  release: env.VERSION.tag,
});

/**
 * @param {Request} request
 * @param {Env} env
 * @param {Surroundings} surroundings
 */
async function answerWebsite(request, env, surroundings) {
  const url = new URL(request.url);
  const document = DOCUMENTS.get(url.pathname);
  if (document !== undefined && isReading(request)) {
    return redirectTo(linkToFile(document, env.VERSION.tag));
  }
  if (url.pathname === "/llms.txt" && isReading(request)) {
    return answerText(writeAgentPage(await readServerFacts(request, env)));
  }
  const file = surroundings.publicFiles.get(url.pathname);
  if (file !== undefined && isReading(request)) return answerPublicFile(url.pathname, file);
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
  const offerAnswer = await answerOffer(request, env, surroundings.now);
  if (offerAnswer !== null) return offerAnswer;
  const person = await findSignedInPerson(request, env);
  const visit = { now: surroundings.now, person };
  if (url.pathname === "/") return answerFront(request, env, visit);
  if (url.pathname === "/join") return answerJoin(request, env, visit);
  if (person === null) {
    const hasAsked =
      url.pathname === "/setup" && (await findVisitorStage(request, env)) === "asked";
    return hasAsked ? redirectTo("/join") : redirectToSignIn(url);
  }
  if (person.status !== "active") {
    const facts = await readServerFacts(request, env);
    // Someone connecting Claude goes on with that. Everything else needs setup first.
    const returnTo = url.pathname === "/authorize" ? url.pathname + url.search : "/setup";
    return answerHtml(request, writeJoinPage(person, facts, returnTo));
  }
  if (url.pathname === "/authorize") return showConsent(request, env, person);
  if (url.pathname === "/setup") return answerSetup(request, env, person);
  const page = await writeMemberPage(request, env, { person, now: surroundings.now });
  if (page !== null) return answerHtml(request, page);
  const missing = writeProblemPage(
    "Nothing here",
    {
      message: "There's no page at this address.",
      next: "Go to your conversations. They show what is waiting for you.",
      link: findStartPage(person),
    },
    person,
  );
  return answerHtml(request, missing, { status: 404 });
}

const SETUP_CHECK_SECONDS = 10;

/**
 * Setup goes on in another tab, so its page loads again by itself until the next step is there.
 * @param {Request} request
 * @param {Env} env
 * @param {Person} person
 */
async function answerSetup(request, env, person) {
  const { searchParams } = new URL(request.url);
  const overview = await askStore(env, { personId: person.id, via: "page" }, "readOverview");
  const isIntroducing = isIntroducingConnectors(overview.setupStep, searchParams);
  const isWaiting = !isIntroducing && isWaitingElsewhere(overview.setupStep);
  const isStuck = searchParams.get("help") === "on";
  const isChecking = isWaiting && !isStuck && searchParams.get("check") !== "off";
  const writeTime = makeTimeWriter(readTimeZone(request));
  const page = writeSetupPage(overview, {
    site: describeSite(request, env),
    writeTime,
    isIntroducing,
    isWaiting,
    isChecking,
    isStuck,
    isByHand: searchParams.get("by") === "hand",
    task: searchParams.get("task"),
  });
  return answerHtml(request, page, {
    ...(isChecking && { refresh: { seconds: SETUP_CHECK_SECONDS } }),
  });
}

/**
 * How many pages of older messages an address asks to go back. Anything odd means none.
 * @param {string | null} text
 */
const readPagesBack = (text) => (/^\d{1,4}$/.test(text ?? "") ? Number(text) : 0);

/**
 * @param {Request} request
 * @param {Env} env
 * @param {{ person: Person, now: number }} visit
 */
async function writeMemberPage(request, env, { person, now }) {
  const { pathname, origin, searchParams } = new URL(request.url);
  const actor = { personId: person.id, via: /** @type {const} */ ("page") };
  const site = describeSite(request, env);
  const writeTime = makeTimeWriter(readTimeZone(request));
  const [, section, id, ...rest] = pathname.split("/");
  if (section === "systems" && rest.length === 1 && rest[0] === "messages") {
    const pagesBack = readPagesBack(searchParams.get("back"));
    const thread = await askAboutSystems(env, actor, "readSystemThread", { linkId: id, pagesBack });
    return writeThreadPage(thread, { host: person, pagesBack, writeTime });
  }
  if (rest.length > 0) return null;
  if (id !== undefined) {
    if (section === "briefs") {
      return writeBriefPage(
        await askStore(env, actor, "readBrief", { briefId: id }),
        person,
        writeTime,
      );
    }
    if (section === "actions") {
      return writeActionPage(await askStore(env, actor, "readAction", { actionId: id }), person);
    }
    if (section === "systems") {
      const system = await askAboutSystems(env, actor, "readSystem", { linkId: id });
      const own = await readOwnSystem(origin, env);
      return writeSystemPage(system, { host: person, own, now, writeTime });
    }
    if (section === "conversations") {
      const conversation = await askStore(env, actor, "readConversation", {
        conversationId: id,
        pagesBack: readPagesBack(searchParams.get("back")),
      });
      return writeConversationPage(conversation, person, writeTime);
    }
    return null;
  }
  if (section === "people") {
    const people = await askStore(env, actor, "listEveryone");
    const links = await askStore(env, actor, "listJoinLinks");
    const overview = await askStore(env, actor, "readOverview");
    return writePeoplePage({ people, links, overview }, { site, writeTime });
  }
  if (section === "systems") {
    return writeSystemsPage(
      await askAboutSystems(env, actor, "listSystems", undefined),
      person,
      now,
    );
  }
  if (section === "instructions") {
    const instructions = await askAboutSystems(env, actor, "readInstructions", undefined);
    return writeInstructionsPage(instructions, { person, writeTime });
  }
  if (section === "settings") {
    return writeSettingsPage(await askStore(env, actor, "readOverview"), origin);
  }
  return section === "conversations"
    ? writeConversationListPage(await askStore(env, actor, "readOverview"), site, writeTime)
    : null;
}

/**
 * Answers a form, but only one sent from this server's own pages by someone signed in.
 * @param {Request} request
 * @param {Env} env
 * @param {Surroundings} surroundings
 */
async function answerForm(request, env, { fetcher, now }) {
  const { pathname, origin } = new URL(request.url);
  if (request.headers.get("Origin") !== origin) {
    throw new RuleError(
      "wrong_origin",
      "That form didn't come from this website.",
      "Open the page here and use its button.",
    );
  }
  if (pathname === "/do/sign-out") return signOut(request, env);
  if (isOfferForm(pathname)) return answerOfferForm(request, await readForm(request), env, now);
  const person = await findSignedInPerson(request, env);
  if (person === null) return redirectTo("/sign-in");
  const form = await readForm(request);
  if (pathname === "/authorize") {
    if (person.status !== "active") return redirectTo("/setup");
    return finishConsent(request, form, env, person);
  }
  const name = pathname.startsWith("/do/") ? pathname.slice("/do/".length) : "";
  const next = await runAction(name, form, {
    env,
    origin,
    person,
    fetcher,
    writeTime: makeTimeWriter(readTimeZone(request)),
  });
  if (next === null) {
    throw new RuleError(
      "not_found",
      "There's no such button.",
      "Go back, reload the page, and try again.",
    );
  }
  return typeof next === "string" ? redirectTo(next) : answerHtml(request, next.page);
}

/** @param {Request} request */
async function readForm(request) {
  const type = request.headers.get("Content-Type") ?? "";
  if (!type.startsWith("application/x-www-form-urlencoded")) {
    throw new RuleError(
      "bad_form",
      "That form couldn't be read.",
      "Reload the page and try again.",
    );
  }
  const body = await readBody(request, MAX_FORM_BYTES);
  if (body === null) {
    throw new RuleError(
      "bad_form",
      "That form is too large.",
      "Shorten the text and send it again.",
    );
  }
  return new URLSearchParams(body);
}
