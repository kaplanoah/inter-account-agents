import test from "node:test";
import assert from "node:assert/strict";
import { setUpServer, writeGitHubAppLink } from "../scripts/server-setup.js";

const ACCOUNT = { id: "7".repeat(32), name: "Ada" };
const CLIENT_ID = "example-client-id";
const CLIENT_SECRET = "s".repeat(40);
const SERVER = "https://inter-account-agents.example.workers.dev";

/**
 * Setup with a pretend person, Wrangler, Cloudflare, and GitHub.
 * @param {{ answers?: string[], existing?: string[] | null, subdomain?: string | null, isSignedIn?: boolean, listError?: string }} [world]
 */
function createWorld({
  answers = ["ada", "y", "Ada", CLIENT_ID, CLIENT_SECRET],
  existing = null,
  subdomain = "example",
  isSignedIn = true,
  listError = 'Worker "inter-account-agents" not found.',
} = {}) {
  /** @type {string[]} */
  const said = [];
  /** @type {string[]} */
  const opened = [];
  /** @type {string[][]} */
  const commands = [];
  /** @type {Record<string, string> | null} */
  let sent = null;
  /** @type {string[]} */
  const hiddenQuestions = [];

  /** @type {import("../scripts/server-setup.js").Tools} */
  const tools = {
    ask: async (question, { isHidden = false } = {}) => {
      if (isHidden) hiddenQuestions.push(question);
      const answer = answers.shift();
      assert.ok(answer !== undefined, `nobody to answer: ${question}`);
      return answer;
    },
    say: (text) => said.push(text),
    openPage: (address) => opened.push(address),
    wrangler: (args, { input } = {}) => {
      commands.push(args);
      if (args[0] === "whoami") {
        return JSON.stringify(
          isSignedIn ? { loggedIn: true, accounts: [ACCOUNT] } : { loggedIn: false },
        );
      }
      if (args[0] === "auth") return JSON.stringify({ type: "oauth", token: "t" });
      if (args[1] === "list") {
        if (existing === null) throw new Error(listError);
        return JSON.stringify(existing.map((name) => ({ name })));
      }
      if (args[1] === "bulk") sent = JSON.parse(input ?? "");
      return "";
    },
    logIn: () => {
      isSignedIn = true;
    },
    readCommit: () => "c".repeat(40),
    makeSecret: () => "r".repeat(64),
    fetcher: /** @type {typeof fetch} */ (
      async (address, options) => {
        const url = String(address);
        if (url.startsWith("https://api.github.com/users/")) {
          return url.endsWith("/ada")
            ? Response.json({ id: 1, type: "User", login: "Ada" })
            : Response.json({}, { status: 404 });
        }
        if (url === `${SERVER}/health`) return Response.json({ ok: true });
        assert.match(url, /^https:\/\/api\.cloudflare\.com\/.*\/workers\/subdomain$/);
        if (options?.method === "PUT") {
          const wanted = JSON.parse(String(options.body)).subdomain;
          if (wanted === "example")
            return Response.json({ success: true, result: { subdomain: wanted } });
          return Response.json({ success: false, errors: [{ code: 10031, message: "Taken" }] });
        }
        return subdomain === null
          ? Response.json({ success: false, errors: [{ code: 10007, message: "None" }] })
          : Response.json({ success: true, result: { subdomain } });
      }
    ),
    pause: async () => {},
  };
  return { tools, said, opened, commands, hiddenQuestions, readSent: () => sent };
}

test("setup asks for four things, and puts the server online", async () => {
  const world = createWorld();
  await setUpServer(world.tools);
  assert.deepEqual(world.readSent(), {
    HOST_GITHUB_ID: "1",
    HOST_NAME: "Ada",
    GITHUB_CLIENT_ID: CLIENT_ID,
    GITHUB_CLIENT_SECRET: CLIENT_SECRET,
    SERVER_SECRET: "r".repeat(64),
  });
  assert.deepEqual(world.commands.at(-1), [
    "deploy",
    "--tag",
    "c".repeat(12),
    "--message",
    "c".repeat(40),
  ]);
  assert.deepEqual(world.opened, [writeGitHubAppLink(SERVER), SERVER]);
  assert.match(world.said.at(-1) ?? "", /Next: sign in there/);
});

test("no secret is shown, or put on a command line", async () => {
  const world = createWorld();
  await setUpServer(world.tools);
  const visible = JSON.stringify([world.said, world.commands, world.opened]);
  assert.doesNotMatch(visible, new RegExp(CLIENT_SECRET));
  assert.doesNotMatch(visible, /r{64}/);
  assert.equal(world.hiddenQuestions.length, 1);
  assert.match(world.hiddenQuestions[0], /client secret/);
});

test("running setup again keeps every secret that is set", async () => {
  const names = [
    "HOST_GITHUB_ID",
    "HOST_NAME",
    "GITHUB_CLIENT_ID",
    "GITHUB_CLIENT_SECRET",
    "SERVER_SECRET",
  ];
  const complete = createWorld({ answers: [], existing: names });
  await setUpServer(complete.tools);
  assert.equal(complete.readSent(), null);

  const partial = createWorld({ answers: ["Ada"], existing: names.toSpliced(1, 1) });
  await setUpServer(partial.tools);
  assert.deepEqual(partial.readSent(), { HOST_NAME: "Ada" });
});

test("setup stops, rather than replace secrets, when it can't tell which are set", async () => {
  const world = createWorld({ listError: "Cloudflare is having trouble." });
  await assert.rejects(setUpServer(world.tools), /having trouble/);
  assert.equal(world.readSent(), null);
});

test("a wrong answer is asked for again, with a reason", async () => {
  const world = createWorld({
    answers: [
      "not a name",
      "nobody",
      "@ada",
      "y",
      "Ada",
      "short",
      CLIENT_ID,
      "short",
      CLIENT_SECRET,
    ],
  });
  await setUpServer(world.tools);
  assert.equal(world.readSent()?.HOST_GITHUB_ID, "1");
  assert.ok(world.said.some((text) => text.includes("GitHub has no user with that name")));
});

test("someone new to Cloudflare signs in and picks an address on the way", async () => {
  const world = createWorld({
    isSignedIn: false,
    subdomain: null,
    answers: ["taken", "example", "ada", "y", "Ada", CLIENT_ID, CLIENT_SECRET],
  });
  await setUpServer(world.tools);
  assert.ok(world.said.some((text) => text.includes("Taken") && text.includes("try another")));
  assert.equal(world.opened.at(-1), SERVER);
});

test("a lost connection asks for the GitHub username again", async () => {
  const world = createWorld({ answers: ["ada", "ada", "y", "Ada", CLIENT_ID, CLIENT_SECRET] });
  const { fetcher } = world.tools;
  let isOffline = true;
  world.tools.fetcher = async (address, options) => {
    if (isOffline && String(address).startsWith("https://api.github.com/")) {
      isOffline = false;
      throw new TypeError("fetch failed");
    }
    return fetcher(address, options);
  };
  await setUpServer(world.tools);
  assert.ok(world.said.some((text) => text.includes("internet connection")));
  assert.equal(world.opened.at(-1), SERVER);
});

test("setup says when Cloudflare can't be reached", async () => {
  const world = createWorld();
  world.tools.fetcher = async () => {
    throw new TypeError("fetch failed");
  };
  await assert.rejects(setUpServer(world.tools), /Cloudflare didn't answer.*internet connection/);
});

/** @param {ReturnType<typeof createWorld>} world */
function breakSavedSignIn({ tools }) {
  const { wrangler, logIn } = tools;
  let isExpired = true;
  tools.wrangler = (args, options) => {
    if (isExpired) throw new Error("Not logged in. Your auth token has expired.");
    return wrangler(args, options);
  };
  return {
    allowSigningIn: () => {
      tools.logIn = () => {
        isExpired = false;
        logIn();
      };
    },
  };
}

test("a saved Cloudflare sign-in that expired is replaced by signing in again", async () => {
  const world = createWorld();
  breakSavedSignIn(world).allowSigningIn();
  await setUpServer(world.tools);
  assert.match(world.said[0], /Sign in to Cloudflare/);
  assert.equal(world.opened.at(-1), SERVER);
});

test("Wrangler's reason shows when signing in again doesn't help", async () => {
  const world = createWorld();
  breakSavedSignIn(world);
  await assert.rejects(setUpServer(world.tools), /auth token has expired/);
});

test("setup asks again when the account or the name isn't right", async () => {
  const hidden = "Ada\u3164";
  const world = createWorld({
    answers: ["ada", "n", "ada", "yes", hidden, "x".repeat(200), "Ada", CLIENT_ID, CLIENT_SECRET],
  });
  await setUpServer(world.tools);
  assert.ok(world.said.includes("GitHub has this account: https://github.com/Ada"));
  assert.equal(world.readSent()?.HOST_NAME, "Ada");
  assert.ok(world.said.some((text) => text.includes("invisible")));
  assert.ok(world.said.some((text) => text.includes("Shorten it")));
});
