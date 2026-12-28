import { INVITATION_COOKIE, JOIN_COOKIE, readCookie, writeCookie } from "./cookies.js";
import { LIMITS } from "./core/limits.js";
import { askStore, openStore } from "./env.js";
import { answerHtml, redirectTo } from "./responses.js";
import { writeMemberFrontPage, writeWelcomePage } from "./pages/front-page.js";
import {
  writeAlreadyJoinedPage,
  writeAskToJoinPage,
  writeAskedFrontPage,
  writeJoinLinkProblemPage,
  writeJoinStatusPage,
} from "./pages/join-pages.js";
import { describeFront } from "./server-facts.js";

/**
 * @typedef {import("./env.js").Env} Env
 * @typedef {import("./core/people.js").Person} Person
 */

const STATUS_CHECK_SECONDS = 30;

/**
 * How far someone who isn't signed in has come: their browser holds a link they can still use, or a
 * request they made with one, or neither.
 * @param {Request} request
 * @param {Env} env
 * @returns {Promise<"invited" | "asked" | "stranger">}
 */
export async function findVisitorStage(request, env) {
  const invitation = readCookie(request, INVITATION_COOKIE);
  if (invitation !== null && (await openStore(env).readJoinLink(invitation)) !== "gone") {
    return "invited";
  }
  const statusToken = readCookie(request, JOIN_COOKIE);
  if (statusToken !== null && (await openStore(env).readJoinStatus(statusToken)) !== null) {
    return "asked";
  }
  return "stranger";
}

/** What each visitor can do next, on the front page. */
const VISITOR_PAGES = {
  invited: writeAskToJoinPage,
  asked: writeAskedFrontPage,
  stranger: writeWelcomePage,
};

/**
 * Answers `/`: what this server is, for everyone, with each person's own next step.
 * @param {Request} request
 * @param {Env} env
 * @param {{ now: number, person: Person | null }} visit
 */
export async function answerFront(request, env, { now, person }) {
  const front = await describeFront(request, env, now);
  if (person === null) {
    const writeVisitorPage = VISITOR_PAGES[await findVisitorStage(request, env)];
    return answerHtml(request, writeVisitorPage(front));
  }
  return answerHtml(request, writeMemberFrontPage(front, person, await readSetupStep(env, person)));
}

/**
 * @param {Env} env
 * @param {Person} person
 */
async function readSetupStep(env, person) {
  if (person.status !== "active") return "connect_chat";
  const overview = await askStore(env, { personId: person.id, via: "page" }, "readOverview");
  return overview.setupStep;
}

/**
 * Answers `/join`: with a link, how to ask, and without one, what became of this browser's request.
 * Opening a link uses nothing up, since a chat app may open it to show a preview. The browser keeps
 * it, so the person can look around, or cancel at GitHub, and still ask.
 * @param {Request} request
 * @param {Env} env
 * @param {{ now: number, person: Person | null }} visit
 */
export async function answerJoin(request, env, { now, person }) {
  const token = new URL(request.url).searchParams.get("link");
  if (person !== null) return answerJoinSignedIn(request, person, token);
  const store = openStore(env);
  if (token !== null) {
    const state = await store.readJoinLink(token);
    if (state === "gone" && (await findVisitorStage(request, env)) === "asked") {
      return redirectTo("/join");
    }
    if (state !== "live") return answerJoinLinkProblem(request, env, state);
    return answerHtml(request, writeAskToJoinPage(await describeFront(request, env, now)), {
      isAddressSecret: true,
      cookies: [writeCookie(INVITATION_COOKIE, token, LIMITS.joinLinkMs / 1000)],
    });
  }
  const statusToken = readCookie(request, JOIN_COOKIE);
  if (statusToken === null) return redirectTo("/");
  const status = await store.readJoinStatus(statusToken);
  const { origin } = new URL(request.url);
  const page = writeJoinStatusPage(status, await store.readHostName(), origin);
  return answerHtml(request, page, {
    ...(status?.status === "waiting" && { refresh: { seconds: STATUS_CHECK_SECONDS } }),
  });
}

/**
 * Someone signed in needs no link, so it leaves the address, and stays good for someone else.
 * @param {Request} request
 * @param {Person} person
 * @param {string | null} token
 */
function answerJoinSignedIn(request, person, token) {
  if (person.status !== "active") return redirectTo("/setup");
  return token === null ? answerHtml(request, writeAlreadyJoinedPage(person)) : redirectTo("/join");
}

/**
 * Every link that can't be used gets the same answer, so it tells nobody which ones existed.
 * @param {Request} request
 * @param {Env} env
 * @param {"gone" | "server_paused"} state
 */
export async function answerJoinLinkProblem(request, env, state) {
  const hostName = state === "gone" ? null : await openStore(env).readHostName();
  const page = writeJoinLinkProblemPage(hostName);
  const status = state === "gone" ? 404 : 503;
  return answerHtml(request, page, { status, isAddressSecret: true });
}
