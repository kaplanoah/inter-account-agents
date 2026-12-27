import test from "node:test";
import assert from "node:assert/strict";
import { setUpDeploys } from "../scripts/deploys-setup.js";

const ACCOUNT = { id: "7".repeat(32), name: "Ada" };
const TOKEN = "t".repeat(40);
const REPOSITORY = "ada/project";

/** @param {{ answers?: string[], permission?: string, branches?: string[], linked?: string }} [world] */
function createWorld({
  answers = [TOKEN],
  permission = "ADMIN",
  branches = ["main"],
  linked = REPOSITORY,
} = {}) {
  /** @type {string[]} */
  const said = [];
  /** @type {{ command: string, input: string | undefined }[]} */
  const changes = [];
  /** @type {import("../scripts/deploys-setup.js").Tools} */
  const tools = {
    repository: REPOSITORY,
    linkedRepository: `https://github.com/${linked}`,
    ask: async (question, { isHidden = false } = {}) => {
      assert.ok(isHidden, "the token never shows");
      const answer = answers.shift();
      assert.ok(answer !== undefined, `nobody to answer: ${question}`);
      return answer;
    },
    say: (text) => said.push(text),
    openPage: () => {},
    logIn: () => assert.fail("already signed in"),
    wrangler: ([command]) =>
      JSON.stringify(
        command === "whoami" ? { loggedIn: true, accounts: [ACCOUNT] } : { token: "own" },
      ),
    github: (args, input) => {
      if (args[0] === "repo") {
        assert.equal(args[2], REPOSITORY, "gh may guess the project a fork came from");
        return JSON.stringify({ nameWithOwner: REPOSITORY, viewerPermission: permission });
      }
      if (args[0] === "api") {
        return JSON.stringify({ branch_policies: branches.map((name) => ({ name })) });
      }
      changes.push({ command: args.join(" "), input });
      return "";
    },
    fetcher: /** @type {typeof fetch} */ (
      async (address, options) => {
        if (String(address).endsWith("/workers/subdomain")) {
          return Response.json({ success: true, result: { subdomain: "example" } });
        }
        assert.ok(String(address).endsWith(`/accounts/${ACCOUNT.id}/tokens/verify`));
        const isGood = new Headers(options?.headers).get("Authorization") === `Bearer ${TOKEN}`;
        return isGood
          ? Response.json({ success: true, result: { status: "active" } })
          : Response.json({ success: false }, { status: 401 });
      }
    ),
  };
  return { tools, said, changes };
}

test("deploys are turned on with the token kept out of every command", async () => {
  const { tools, said, changes } = createWorld();
  await setUpDeploys(tools);
  const place = `--env production --repo ${REPOSITORY}`;
  assert.deepEqual(changes, [
    { command: `secret set CLOUDFLARE_API_TOKEN ${place}`, input: TOKEN },
    { command: `secret set CLOUDFLARE_ACCOUNT_ID ${place}`, input: ACCOUNT.id },
    {
      command: `secret set SITE_URL ${place}`,
      input: "https://inter-account-agents.example.workers.dev",
    },
    {
      command: `variable set DEPLOY_TO_CLOUDFLARE --body true --repo ${REPOSITORY}`,
      input: undefined,
    },
    { command: `workflow run ci.yml --ref main --repo ${REPOSITORY}`, input: undefined },
  ]);
  assert.ok(!said.join().includes(TOKEN));
});

test("a token Cloudflare refuses is asked for again", async () => {
  const { tools, said, changes } = createWorld({ answers: ["short", "x".repeat(40), TOKEN] });
  await setUpDeploys(tools);
  assert.ok(said.some((text) => text.includes("doesn't accept that token")));
  assert.equal(changes[0].input, TOKEN);
});

test("no token is asked for unless only main could use it", async () => {
  for (const branches of [[], ["main", "*"]]) {
    const { tools, changes } = createWorld({ branches, answers: [] });
    await assert.rejects(setUpDeploys(tools), /npm run settings -- --apply/);
    assert.deepEqual(changes, []);
  }
});

test("a fork whose website still links to the original is told what to change", async () => {
  const { tools, changes } = createWorld({ linked: "someone/original", answers: [] });
  await assert.rejects(
    setUpDeploys(tools),
    /repository\.js, set REPOSITORY to "https:\/\/github\.com\/ada\/project"/,
  );
  assert.deepEqual(changes, []);
});

test("someone who doesn't own the repository, or has no gh, is told what to do", async () => {
  const { tools } = createWorld({ permission: "READ" });
  await assert.rejects(setUpDeploys(tools), /fork it/);
  tools.github = () => {
    throw new Error("spawnSync gh ENOENT");
  };
  await assert.rejects(setUpDeploys(tools), /cli\.github\.com[^]*gh auth login/);
});
