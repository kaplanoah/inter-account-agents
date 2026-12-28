import { JOIN_COOKIE, readCookie } from "./cookies.js";
import { openStore } from "./env.js";
import { answerHtml, redirectTo } from "./responses.js";
import {
  writeAskToJoinPage,
  writeJoinLinkProblemPage,
  writeJoinStatusPage,
} from "./pages/join-pages.js";
import { describeFront } from "./server-facts.js";

const STATUS_CHECK_SECONDS = 30;

/**
 * Answers `/join`: with a link, how to ask, and without one, what became of this browser's request.
 * Opening a link uses nothing up, since a chat app may open it to show a preview.
 * @param {Request} request
 * @param {import("./env.js").Env} env
 * @param {number} now
 */
export async function answerJoin(request, env, now) {
  const { origin, searchParams } = new URL(request.url);
  const store = openStore(env);
  const token = searchParams.get("link");
  if (token !== null) {
    const state = await store.readJoinLink(token);
    if (state !== "live") return answerJoinLinkProblem(env, state);
    const page = writeAskToJoinPage(await describeFront(request, env, now), token);
    return answerHtml(page, { isAddressSecret: true });
  }
  const statusToken = readCookie(request, JOIN_COOKIE);
  if (statusToken === null) return redirectTo("/");
  const status = await store.readJoinStatus(statusToken);
  const page = writeJoinStatusPage(status, await store.readHostName(), origin);
  return answerHtml(page, {
    ...(status?.status === "waiting" && { refresh: { seconds: STATUS_CHECK_SECONDS } }),
  });
}

/**
 * Every link that can't be used gets the same answer, so it tells nobody which ones existed.
 * @param {import("./env.js").Env} env
 * @param {"gone" | "server_paused"} state
 */
export async function answerJoinLinkProblem(env, state) {
  const hostName = state === "gone" ? null : await openStore(env).readHostName();
  return answerHtml(writeJoinLinkProblemPage(hostName), { status: state === "gone" ? 404 : 503 });
}
