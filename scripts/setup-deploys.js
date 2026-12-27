// Lets GitHub put each reviewed change on your live server, after `npm run setup`:
//   npm run setup:deploys
import { REPOSITORY } from "../worker/src/repository.js";
import { setUpDeploys } from "./deploys-setup.js";
import { readOwnRepository } from "./own-repository.js";
import { ask, logIn, openPage, runGitHubTool, runSetup, wrangler } from "./terminal.js";

await runSetup("npm run setup:deploys", () =>
  setUpDeploys({
    ask,
    say: console.log,
    openPage,
    wrangler,
    logIn,
    github: runGitHubTool,
    fetcher: fetch,
    repository: readOwnRepository(),
    linkedRepository: REPOSITORY,
  }),
);
