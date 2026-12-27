import { answerRequest } from "./answer.js";
import codeFont from "./pages/commit-mono/commit-mono.woff2" with { type: "bytes" };
import textFont from "./pages/figtree/figtree.woff2" with { type: "bytes" };
import { FONT_PATHS } from "./pages/html.js";

export { ServerStore } from "./store.js";

const FONTS = new Map([
  [FONT_PATHS.text, textFont],
  [FONT_PATHS.code, codeFont],
]);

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
      fonts: FONTS,
    }),
};
