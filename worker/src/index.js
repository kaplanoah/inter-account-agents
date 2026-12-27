import { answerRequest } from "./answer.js";
import codeFont from "./pages/commit-mono/commit-mono.woff2" with { type: "bytes" };
import textFont from "./pages/figtree/figtree.woff2" with { type: "bytes" };
// @ts-expect-error TypeScript reads it as code to run here, not as the bytes that browsers get.
import copyScript from "./pages/copy-button/copy-button.js" with { type: "bytes" };
import phoneIcon from "./pages/icon/apple-touch-icon.png" with { type: "bytes" };
import oldTabIcon from "./pages/icon/favicon.ico" with { type: "bytes" };
import tabIcon from "./pages/icon/icon.svg" with { type: "bytes" };
import { silenceWarnings } from "./problem-log.js";
import { COPY_SCRIPT_PATH, FONT_PATHS, ICON_PATHS } from "./pages/html.js";

export { ServerStore } from "./store.js";

silenceWarnings();

const PUBLIC_FILES = new Map([
  [ICON_PATHS.tab, tabIcon],
  [ICON_PATHS.oldTab, oldTabIcon],
  [ICON_PATHS.phone, phoneIcon],
  [FONT_PATHS.text, textFont],
  [FONT_PATHS.code, codeFont],
  [COPY_SCRIPT_PATH, copyScript],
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
      publicFiles: PUBLIC_FILES,
    }),
};
