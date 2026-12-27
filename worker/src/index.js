import { answerRequest } from "./answer.js";

export { ServerStore } from "./store.js";

export default {
  /**
   * @param {Request} request
   * @param {import("./env.js").Env} env
   * @param {any} executionContext
   */
  fetch: (request, env, executionContext) =>
    answerRequest(request, env, { now: Date.now(), fetcher: fetch, executionContext }),
};
