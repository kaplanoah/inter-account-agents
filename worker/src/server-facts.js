import { openStore } from "./env.js";
import { makeClockWriter } from "./pages/html.js";
import { answerJson, answerText, isReading } from "./responses.js";
import { readTimeZone } from "./time-zone.js";

/** @typedef {import("./env.js").Env} Env */

/**
 * @param {Request} request
 * @param {Env} env
 */
export function answerHealth(request, env) {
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
 * @returns {Promise<import("./pages/front-page.js").Exchange>}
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
 * @param {Request} request
 * @param {Env} env
 */
export const readServerFacts = async (request, env) => ({
  origin: new URL(request.url).origin,
  hostName: await openStore(env).readHostName(),
  lifeDays: await openStore(env).readLifeDays(),
  health: describeHealth(env),
});

/**
 * What the front page shows, at whichever address it was asked for.
 * @param {Request} request
 * @param {Env} env
 * @param {number} now
 * @returns {Promise<import("./pages/front-page.js").Front>}
 */
export async function describeFront(request, env, now) {
  const { origin, pathname, searchParams } = new URL(request.url);
  searchParams.set("at", String(now));
  return {
    server: await readServerFacts(request, env),
    exchange: await askHealth(origin, env, now),
    writeClock: makeClockWriter(readTimeZone(request)),
    refreshPath: `${pathname}?${searchParams}`,
  };
}
