import { runAction } from "./actions.js";
import { finishConsent, showConsent } from "./authorize.js";
import { RuleError } from "./core/rule-error.js";
import { DOORS, answerDoor, answerOAuth } from "./doors/oauth.js";
import { askStore, openStore } from "./env.js";
import { answerJoin } from "./join.js";
import { linkToFile } from "./repository.js";
import { writeAgentPage } from "./pages/agent-page.js";
import { COPY_SCRIPT_PATH, makeClockWriter, makeTimeWriter } from "./pages/html.js";
import {
  writeActionPage,
  writeBriefPage,
  writeConversationPage,
  writeHomePage,
  writeJoinPage,
  writePeoplePage,
  writeProblemPage,
  writeSettingsPage,
  writeSetupPage,
  writeWelcomePage,
} from "./pages/pages.js";
import { logProblem } from "./problem-log.js";
import { readBody } from "./request-body.js";
import { answerPublicFile, answerHtml, answerJson, answerText, redirectTo } from "./responses.js";
import { isWaitingElsewhere } from "./setup-steps.js";
import {
  beginSignIn,
  findSignedInPerson,
  finishSignIn,
  redirectToSignIn,
  signOut,
} from "./sign-in.js";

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
    return answerProblem(error);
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
  if (pathname === "/oauth/token") return answerToken(request, env, executionContext);
  if (pathname.startsWith("/.well-known/")) {
    return answerDiscovery(request, env, executionContext);
  }
  const name = /** @type {const} */ (["chat", "background"]).find(
    (door) => pathname === DOORS[door].path,
  );
  return name === undefined ? null : answerDoor(name, request, env, executionContext);
}

/** Where each problem is put right, when that isn't the front page. @type {Record<string, { label: string, href: string }>} */
const WAYS_ON = {
  sign_in_failed: { label: "Sign in again", href: "/sign-in" },
  not_invited: { label: "Sign in again", href: "/sign-in" },
  ...Object.fromEntries(
    [
      "bad_fire_url",
      "bad_key",
      "no_task",
      "daily_limit",
      "bad_authorization",
      "bad_app",
      "unknown_app",
    ].map((code) => [code, { label: "Go to setup", href: "/setup" }]),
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
};
const FRONT_PAGE = { label: "Back to the front page", href: "/" };

/** @param {unknown} error */
function answerProblem(error) {
  if (error instanceof RuleError) {
    const { code, message, next } = error;
    const link = WAYS_ON[code] ?? FRONT_PAGE;
    const status = code === "not_found" ? 404 : 400;
    return answerHtml(writeProblemPage("That didn't work", { message, next, link }), { status });
  }
  logProblem("Answering a page failed", error);
  const page = writeProblemPage("Something broke", {
    message: "The server hit a problem it didn't expect. It isn't something you did.",
    next: "Try again in a minute. If it keeps happening, tell the person who runs this server.",
    link: FRONT_PAGE,
  });
  return answerHtml(page, { status: 500 });
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** @param {Request} request */
const isReading = ({ method }) => method === "GET" || method === "HEAD";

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
 * @param {Request} request
 * @param {Env} env
 */
function answerHealth(request, env) {
  if (!isReading(request)) {
    return answerText("This address only answers GET requests.", 405, { Allow: "GET, HEAD" });
  }
  return answerJson(describeHealth(env));
}

/**
 * What `/health` answers, which the front page shows too.
 * @param {Env} env
 */
const describeHealth = (env) => ({ ok: true, release: env.VERSION.tag });

/**
 * Asks `/health` as a visitor would, for the front page to show.
 * @param {string} origin
 * @param {Env} env
 * @param {number} now
 * @returns {Promise<import("./pages/pages.js").Exchange>}
 */
async function askHealth(origin, env, now) {
  const address = `${origin}/health`;
  const response = answerHealth(new Request(address), env);
  return {
    address,
    body: await response.text(),
    answeredAt: now,
  };
}

/**
 * The time zone Cloudflare thinks a visitor is in.
 * @param {Request} request
 */
const readTimeZone = (request) =>
  /** @type {{ cf?: { timezone?: string } }} */ (request).cf?.timezone ?? "UTC";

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
 */
const readServerFacts = async (request, env) => ({
  origin: new URL(request.url).origin,
  hostName: await openStore(env).readHostName(),
  lifeDays: await openStore(env).readLifeDays(),
  health: describeHealth(env),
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
  if (url.pathname === "/join") return answerJoin(request, env);
  const person = await findSignedInPerson(request, env);
  if (person === null) {
    if (url.pathname !== "/") return redirectToSignIn(url);
    const exchange = await askHealth(url.origin, env, surroundings.now);
    const writeClock = makeClockWriter(readTimeZone(request));
    return answerHtml(writeWelcomePage(await readServerFacts(request, env), exchange, writeClock));
  }
  if (person.status !== "active") {
    const facts = await readServerFacts(request, env);
    return answerHtml(writeJoinPage(person.name, facts, url.pathname + url.search));
  }
  if (url.pathname === "/authorize") return showConsent(request, env, person);
  if (url.pathname === "/setup") return answerSetup(request, env, person);
  const page = await writeMemberPage(request, env, person);
  if (page !== null) return answerHtml(page);
  const missing = writeProblemPage(
    "Nothing here",
    {
      message: "There's no page at this address.",
      next: "Go to the front page. It shows what is waiting for you.",
      link: FRONT_PAGE,
    },
    person,
  );
  return answerHtml(missing, { status: 404 });
}

const SETUP_CHECK_SECONDS = 20;

/**
 * Setup goes on in another tab, so its page loads again by itself until the next step is there.
 * `by=hand` stays in the address, so each step after that shows its clicks too.
 * @param {Request} request
 * @param {Env} env
 * @param {Person} person
 */
async function answerSetup(request, env, person) {
  const { origin, searchParams } = new URL(request.url);
  const overview = await askStore(env, { personId: person.id, via: "page" }, "readOverview");
  const isChecking = isWaitingElsewhere(overview.setupStep) && searchParams.get("check") !== "off";
  const writeTime = makeTimeWriter(readTimeZone(request));
  const isByHand = searchParams.get("by") === "hand";
  const site = describeSite(request, env);
  return answerHtml(writeSetupPage(overview, { site, writeTime, isChecking, isByHand }), {
    script: `${origin}${COPY_SCRIPT_PATH}`,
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
 * @param {Person} person
 */
async function writeMemberPage(request, env, person) {
  const { pathname, origin, searchParams } = new URL(request.url);
  const actor = { personId: person.id, via: /** @type {const} */ ("page") };
  const site = describeSite(request, env);
  const writeTime = makeTimeWriter(readTimeZone(request));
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
    if (section === "actions") {
      return writeActionPage(await askStore(env, actor, "readAction", { actionId: id }), person);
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
  if (section === "settings") {
    return writeSettingsPage(await askStore(env, actor, "readOverview"), origin);
  }
  return section === ""
    ? writeHomePage(await askStore(env, actor, "readOverview"), site, writeTime)
    : null;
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
    throw new RuleError(
      "wrong_origin",
      "That form didn't come from this website.",
      "Open the page here and use its button.",
    );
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
  return typeof next === "string" ? redirectTo(next) : answerHtml(next.page);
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
