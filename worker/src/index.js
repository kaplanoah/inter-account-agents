import privacy from "../../docs/privacy.md" with { type: "text" };
import security from "../../docs/security.md" with { type: "text" };
import { answerRequest } from "./answer.js";
import font from "./pages/figtree/figtree.woff2" with { type: "bytes" };

export { ServerStore } from "./store.js";

export default {
  /**
   * @param {Request} request
   * @param {import("./env.js").Env} env
   * @param {any} executionContext
   */
  fetch: (request, env, executionContext) =>
    answerRequest(request, env, {
      now: Date.now(),
      fetcher: fetch,
      executionContext,
      documents: { privacy, security },
      font,
    }),
};
