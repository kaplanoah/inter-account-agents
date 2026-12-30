import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { GUARD_REFUSAL } from "../worker/src/core/guard.js";
import { createTables } from "../worker/src/core/schema.js";
import { tidyUp } from "../worker/src/core/housekeeping.js";
import { HOUR_MS, LIMITS } from "../worker/src/core/limits.js";
import { isFireUrl } from "../worker/src/delivery.js";
import { failWakeup, claimWakeups } from "../worker/src/core/wakeups.js";
import { describeSetup, suggestAfterOverview } from "../worker/src/doors/next-steps.js";
import { REPOSITORY } from "../worker/src/repository.js";
import {
  CONNECTORS_INTRODUCTION,
  CONNECTORS_PICTURE,
  describeSetupStep,
  describeTaskConnection,
  guideSetupRequest,
  isGuided,
  isWaitingElsewhere,
  writeSetupRequest,
} from "../worker/src/setup-steps.js";
import { CONVERSATION_START_STEPS } from "../worker/src/conversation-steps.js";
import { createTestServer, finishSetup } from "./test-server.js";
import { createTestWebsite } from "./test-website.js";

const { suggestAfterRefusal } = await import("../worker/src/doors/background-door.js");

const ORIGIN = "https://inter-account-agents.example.com";
const SITE = { origin: ORIGIN, release: "0123456789ab" };
const TASK = {
  fireUrl: "https://api.anthropic.com/v1/claude_code/routines/trig_1/fire",
  key: "example-token-value",
};

/** @param {ReturnType<typeof createTestServer>} server @param {string} personId */
const readStep = (server, personId) => server.run(personId, "page", "readOverview").setupStep;

/** @param {ReturnType<typeof createTestServer>} server @param {string} personId */
function connectBoth(server, personId) {
  server.run(personId, "page", "saveConnection", { door: "chat" });
  server.run(personId, "page", "saveConnection", { door: "background" });
}

/** A website whose pretend Claude takes wake-ups, or answers as the test says. */
function createWebsiteWithClaude(status = 200) {
  /** @type {string[]} */
  const codes = [];
  const website = createTestWebsite(
    /** @type {typeof fetch} */ (
      async (_address, options) => {
        const { text } = JSON.parse(String(options?.body));
        codes.push(text.slice("Turn code: ".length));
        return new Response("{}", { status });
      }
    ),
  );
  connectBoth(website.server, website.ada.personId);
  return { ...website, codes };
}

test("setup goes one step at a time, from what the server has seen", () => {
  const server = createTestServer();
  const { ada } = server;
  assert.equal(readStep(server, ada), "connect_chat");
  server.run(ada, "page", "saveConnection", { door: "chat" });
  assert.equal(readStep(server, ada), "connect_background");
  server.run(ada, "page", "saveConnection", { door: "background" });
  assert.equal(readStep(server, ada), "save_task");
  server.run(ada, "page", "saveWakeSettings", { fireUrl: "https://x.test", sealedKey: "k" });
  assert.equal(readStep(server, ada), "test_task");
  const { turnCode } = server.run(ada, "page", "startTaskTest");
  assert.equal(readStep(server, ada), "wait_for_test");
  assert.equal(
    server.run(ada, "background", "answerTaskTest", {
      code: turnCode,
      guardAnswer: server.tryLockedTool(ada, turnCode),
    }),
    "works",
  );
  assert.equal(readStep(server, ada), "done");
  server.run(ada, "page", "forgetConnections");
  assert.equal(readStep(server, ada), "connect_chat");
});

test("saving the task tests it, and its answer finishes setup", async () => {
  const { server, submit, browse, ada, codes } = createWebsiteWithClaude();
  const saved = await submit(ada, "/do/save-wake-settings", TASK);
  assert.equal(saved.headers.get("Location"), "/setup");
  assert.match(await (await browse(ada, "/setup")).text(), /Testing the background task/);
  server.run(ada.personId, "background", "answerTaskTest", {
    code: codes[0],
    guardAnswer: server.tryLockedTool(ada.personId, codes[0]),
  });
  assert.match(await (await browse(ada, "/setup")).text(), /You&#39;re set up|You're set up/);
});

test("a task that can't start says why, and what to do", async () => {
  for (const [status, step] of /** @type {const} */ ([
    [401, "fix_token"],
    [404, "fix_token"],
    [429, "retry_test"],
    [503, "retry_test"],
  ])) {
    const { server, submit, ada } = createWebsiteWithClaude(status);
    await submit(ada, "/do/save-wake-settings", TASK);
    assert.equal(readStep(server, ada.personId), step, String(status));
  }
});

test("a task that starts and never answers leads to a fix, and a late answer still counts", () => {
  const server = createTestServer();
  const { ada } = server;
  connectBoth(server, ada);
  server.run(ada, "page", "saveWakeSettings", { fireUrl: "https://x.test", sealedKey: "k" });
  const { turnCode } = server.run(ada, "page", "startTaskTest");
  server.passTime(LIMITS.taskTestMs);
  assert.equal(readStep(server, ada), "fix_task");
  assert.equal(
    server.run(ada, "background", "answerTaskTest", {
      code: turnCode,
      guardAnswer: server.tryLockedTool(ada, turnCode),
    }),
    "works",
  );
  assert.equal(readStep(server, ada), "done");
});

test("a test code works only for its owner, once, in time, and opens no conversation", () => {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  server.run(ada, "page", "saveWakeSettings", { fireUrl: "https://x.test", sealedKey: "k" });
  const { turnCode: code } = server.run(ada, "page", "startTaskTest");
  assert.equal(
    server.run(sam, "background", "answerTaskTest", { code, guardAnswer: GUARD_REFUSAL }),
    "not_a_test",
  );
  assert.equal(
    server.run(ada, "background", "answerTaskTest", { code: "guess", guardAnswer: GUARD_REFUSAL }),
    "not_a_test",
  );
  assert.equal(
    server.refuse(ada, "background", "openTurn", { code, guardAnswer: GUARD_REFUSAL }),
    "turn_over",
  );
  assert.doesNotMatch(
    JSON.stringify(server.sql.exec("SELECT * FROM task_status").toArray()),
    new RegExp(code),
  );
  server.passTime(LIMITS.turnStartMs);
  assert.equal(
    server.run(ada, "background", "answerTaskTest", { code, guardAnswer: GUARD_REFUSAL }),
    "not_a_test",
  );
});

test("tests count toward the limits on starts, and only the website can start one", () => {
  const server = createTestServer();
  const { ada } = server;
  assert.equal(server.refuse(ada, "page", "startTaskTest"), "no_task");
  server.run(ada, "page", "saveWakeSettings", { fireUrl: "https://x.test", sealedKey: "k" });
  assert.equal(server.refuse(ada, "chat", "startTaskTest"), "not_allowed");
  for (let count = 0; count < LIMITS.wakeupsPerPersonPerDay; count += 1) {
    if (count === LIMITS.wakeupsPerPersonPerHour) {
      assert.equal(server.refuse(ada, "page", "startTaskTest"), "hourly_limit");
    }
    if (count % LIMITS.wakeupsPerPersonPerHour === 0) server.passTime(HOUR_MS);
    server.run(ada, "page", "startTaskTest");
  }
  assert.equal(server.refuse(ada, "page", "startTaskTest"), "daily_limit");
});

test("starting again keeps conversations and membership, and asks for everything else again", async () => {
  const { server, browse, submit, ada } = createTestWebsite();
  const sam = server.invite("Sam", "github:2");
  finishSetup(server, server.ada);
  const conversationId = server.openConversation(server.ada, sam);
  const asking = await (await submit(ada, "/do/ask-start-setup-again", {})).text();
  assert.match(
    asking,
    /Start setup again\?[^]*delete the Human-prompted messaging\s+and\s+Autonomous messaging\s+connectors/,
  );
  assert.equal(readStep(server, server.ada), "done", "nothing happens before the second button");

  server.run(server.ada, "page", "startSetupAgain");
  assert.match(await (await browse(ada, "/setup")).text(), /Before you join, Ada/);
  assert.deepEqual(server.wake(), []);
  await submit(ada, "/do/accept-privacy", { returnTo: "/setup" });
  assert.equal(readStep(server, server.ada), "connect_chat");
  assert.equal(server.run(server.ada, "page", "listEveryone")[0].isHost, true);

  finishSetup(server, server.ada);
  const [turn] = server.wake();
  assert.equal(server.openTurn(turn.personId, turn.code).brief.id.length > 0, true);
  assert.equal(
    server.run(server.ada, "page", "readConversation", { conversationId }).state,
    "going",
  );
});

/**
 * Gives someone a Claude's sign-in, as the sign-in library stores it.
 * @param {ReturnType<typeof createTestWebsite>} website
 * @param {string} personId
 */
function saveGrant({ env }, personId) {
  const name = `grant:${personId}:one`;
  const stored = /** @type {any} */ (env.OAUTH_KV).stored;
  stored.set(name, JSON.stringify({ id: "one", userId: personId }));
  return () => stored.has(name);
}

/** @param {ReturnType<typeof createTestWebsite>} website Its KV answers again after the returned call. */
function breakKeyStore({ env }) {
  const namespace = /** @type {any} */ (env.OAUTH_KV);
  const { list } = namespace;
  namespace.list = () => Promise.reject(new Error("KV is down."));
  return () => {
    namespace.list = list;
  };
}

test("starting again changes nothing unless the old Claudes were disconnected", async () => {
  const website = createTestWebsite();
  const { server, submit, ada } = website;
  finishSetup(server, server.ada);
  const hasGrant = saveGrant(website, server.ada);
  const repair = breakKeyStore(website);
  assert.equal((await submit(ada, "/do/start-setup-again", {})).status, 500);
  assert.equal(readStep(server, server.ada), "done");
  repair();
  assert.equal((await submit(ada, "/do/start-setup-again", {})).status, 303);
  assert.equal(hasGrant(), false);
});

test("joining again never brings an old Claude's sign-in back", async () => {
  const website = createTestWebsite();
  const { server, submit, join, inviteOnly } = website;
  const { personId } = join("Sam", "github:2");
  const hasGrant = saveGrant(website, personId);
  server.run(server.ada, "page", "removePerson", { personId });
  const sam = inviteOnly("Sam", "github:2");
  assert.equal(sam.personId, personId);
  const repair = breakKeyStore(website);
  const accept = () => submit(sam, "/do/accept-privacy", { returnTo: "/setup" });
  assert.equal((await accept()).status, 500);
  assert.equal(server.refuse(personId, "chat", "readOverview"), "not_a_member");
  repair();
  assert.equal((await accept()).status, 303);
  assert.equal(hasGrant(), false);

  const hasNewGrant = saveGrant(website, personId);
  await accept();
  assert.equal(hasNewGrant(), true, "someone already in keeps their Claudes");
});

test("connecting a background Claude again starts only the turns that are its own", () => {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  finishSetup(server, ada);
  const conversationId = server.openConversation(ada, sam);
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  server.run(ada, "background", "sendTurnMessage", { code, text: "Thursday?" });
  server.run(ada, "background", "finishTurn", { code, outcome: "waiting" });
  const reconnect = () => {
    server.run(ada, "page", "forgetWakeSettings");
    finishSetup(server, ada);
    return server.wake().length;
  };
  assert.equal(reconnect(), 0, "it is Sam's move");
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Yes" });
  assert.equal(reconnect(), 1);
});

test("a setup message asks for exactly what its step needs", () => {
  const read = (/** @type {"save_task" | "fix_token" | "fix_guard"} */ step) =>
    describeSetupStep(step, SITE)?.claude?.text ?? "";
  assert.match(read("save_task"), /make the task and its environment/);
  assert.match(read("fix_guard"), /make a new environment/);
  assert.doesNotMatch(read("fix_token"), /Please make/);
});

test("someone who needs a new environment gets the task's new instructions too", () => {
  const guide = describeSetupStep("fix_guard", SITE);
  assert.match(guide?.claude?.text ?? "", /update the task's instructions/);
  assert.match(guide?.byHand?.steps.join(" ") ?? "", /See the instructions/);
  const links = guide?.byHand?.links.map(({ href }) => href) ?? [];
  assert.ok(links.some((href) => href.endsWith("/docs/background-prompt.txt")));
});

test("a background Claude that stops working later brings the setup step back", () => {
  const start = () => {
    const server = createTestServer();
    const { ada } = server;
    const sam = server.invite("Sam", "github:2");
    connectBoth(server, ada);
    server.connectBackground(ada);
    server.openConversation(ada, sam);
    return { server, ada };
  };
  const refused = start();
  const [wakeup] = claimWakeups(refused.server.context);
  failWakeup(refused.server.context, wakeup.id);
  assert.equal(readStep(refused.server, refused.ada), "fix_token");

  const silent = start();
  silent.server.wake();
  silent.server.passTime(LIMITS.turnStartMs);
  tidyUp(silent.server.context);
  assert.equal(readStep(silent.server, silent.ada), "fix_task");

  const working = start();
  const [{ code }] = working.server.wake();
  working.server.openTurn(working.ada, code);
  assert.equal(readStep(working.server, working.ada), "done");
});

test("every setup step says what to do, and links only to Claude, this server, or its guide", () => {
  for (const step of /** @type {const} */ ([
    "connect_chat",
    "connect_background",
    "save_task",
    "test_task",
    "wait_for_test",
    "retry_test",
    "fix_token",
    "fix_task",
    "fix_guard",
  ])) {
    const guide = describeSetupStep(step, SITE);
    assert.ok(guide !== null && guide.instructions.length > 0, step);
    const links = [
      guide.clicks?.link,
      ...(guide.byHand?.links ?? []),
      guide.claude?.link,
      guide.afterClaude?.link,
    ];
    const hasWayOn = guide.here !== undefined || isGuided(guide) || isWaitingElsewhere(step);
    assert.ok(hasWayOn, `${step} has no way on`);
    for (const link of links.filter((link) => link !== undefined)) {
      const { origin } = new URL(link.href, ORIGIN);
      assert.ok([ORIGIN, "https://claude.ai", "https://github.com"].includes(origin), step);
    }
  }
  const link = new URL(describeSetupStep("connect_background", SITE)?.clicks?.link.href ?? "");
  assert.equal(link.searchParams.get("connectorUrl"), `${ORIGIN}/background/mcp`);
});

test("each step in a list has its bold part near the front, not after where it is", () => {
  const guides = /** @type {const} */ ([
    "connect_chat",
    "connect_background",
    "save_task",
    "fix_token",
    "fix_task",
    "fix_guard",
  ]).map((step) => describeSetupStep(step, SITE));
  const steps = [
    ...guides.flatMap((guide) => [
      ...(guide?.clicks?.steps ?? []),
      ...(guide?.byHand?.steps ?? []),
    ]),
    ...["trig_1", null].flatMap((task) => describeTaskConnection(task).steps),
    ...CONVERSATION_START_STEPS,
    ...["README.md", "docs/join.md", "docs/setup.md"].flatMap((path) =>
      [...readFileSync(path, "utf8").matchAll(/^\s*\d+\. (.*\*\*.*)$/gm)].map(([, step]) => step),
    ),
  ].filter((step) => step.includes("**"));
  assert.ok(steps.length > 30);
  for (const step of steps) assert.doesNotMatch(step, /^(In|On|Under|At|The) /, step);
});

test("a Claude helping with setup hears what to try when someone gets stuck", () => {
  const server = createTestServer();
  const setup = describeSetup(server.run(server.ada, "chat", "readOverview"), SITE);
  assert.match(
    setup?.instructions.join(" ") ?? "",
    /These start on https:[^ ]*\/setup\?add=first: Click \*\*Add to Claude\*\* below\.[^]*Click \*\*Add\*\*[^]*Click \*\*Connect\*\*[^]*Select \*\*Allow\*\*[^]*If no pop-up opens/,
  );
});

test("every problem page says what to do next, and has a button that goes there", async () => {
  const { browse, submit, ada } = createWebsiteWithClaude();
  const responses = [
    await browse(ada, "/missing"),
    await browse(ada, "/briefs/unknown"),
    await browse(ada, "/conversations/unknown"),
    await browse(null, "/sign-in/callback?code=x&state=y"),
    await submit(ada, "/do/unknown", {}),
    await submit(ada, "/do/pause", {}, { origin: null }),
    await submit(ada, "/do/save-wake-settings", { ...TASK, fireUrl: "https://evil.example" }),
    await submit(ada, "/do/save-wake-settings", { fireUrl: TASK.fireUrl }),
    await submit(ada, "/do/invite-person", { username: "not a name", name: "Eve" }),
  ];
  for (const response of responses) {
    assert.ok(response.status >= 400);
    const page = await response.text();
    assert.match(page, /<strong>Next:<\/strong> \w/);
    assert.match(page, /<a class="button" href="\/[\w-]*(\?task=ready)?">/);
  }
});

test("something unexpected still gives a page with a way on, and no details", async (context) => {
  const log = context.mock.method(console, "error", () => {});
  const { browse, server, ada } = createTestWebsite();
  server.sql.exec("DROP TABLE conversations");
  const response = await browse(ada, "/");
  assert.equal(response.status, 500);
  const page = await response.text();
  assert.match(page, /<strong>Next:<\/strong> Try again/);
  assert.doesNotMatch(page, /no such table/);
  assert.equal(log.mock.callCount(), 1);
});

test("Claude hears the most pressing next step first", () => {
  const server = createTestServer();
  const { ada } = server;
  const suggest = (/** @type {string} */ personId) =>
    suggestAfterOverview(server.run(personId, "chat", "readOverview"), ORIGIN);
  assert.match(suggest(ada), /Setup isn't finished/);
  for (const personId of [ada, server.invite("Sam", "github:2")]) {
    connectBoth(server, personId);
    server.run(personId, "page", "saveWakeSettings", { fireUrl: "https://x.test", sealedKey: "k" });
    const { turnCode } = server.run(personId, "page", "startTaskTest");
    server.run(personId, "background", "answerTaskTest", {
      code: turnCode,
      guardAnswer: server.tryLockedTool(personId, turnCode),
    });
  }
  const sam = server.run(ada, "chat", "readOverview").people[0].id;
  assert.match(suggest(ada), /first conversation/);
  const brief = server.run(ada, "chat", "proposeBrief", { friendId: sam, topic: "A", goal: "B" });
  assert.match(suggest(ada), /waiting for approval/);
  assert.match(
    suggest(ada),
    /^If your account owner, in their own message in this chat, just asked you to start something with someone, [^]*do only that now\.[^]* Otherwise: A brief is waiting/,
    "what waits doesn't push aside what they just asked for",
  );
  server.run(ada, "page", "approveBrief", { briefId: brief.id });
  assert.match(suggest(sam), /There is an invitation/);
  server.run(ada, "page", "pause");
  assert.match(suggest(ada), /off switch is on/);
});

test("a background Claude either fixes a refusal, stops, or leaves it to its person", () => {
  const suggest = (/** @type {string} */ code) =>
    suggestAfterRefusal(/** @type {any} */ ({ code, next: "Shorten it." }));
  assert.equal(suggest("too_long"), "Shorten it.");
  assert.equal(suggest("turn_over"), "Shorten it.");
  assert.match(suggest("not_a_member"), /^Stop here/);
  assert.match(suggest("conversation_over"), /finish_turn with outcome done/);
  assert.match(suggest("sending_limit"), /finish_turn with outcome waiting/);
  assert.match(suggest("message_limit"), /finish_turn with outcome needs_owner.*Shorten it\./);
});

test("what earlier versions kept for features that are gone is deleted", () => {
  const { sql } = createTestServer();
  const tables = ["alerts", "alert_settings", "chat_passes", "chat_approval_off"];
  for (const table of tables) {
    sql.exec(`CREATE TABLE ${table} (person_id TEXT PRIMARY KEY)`);
    sql.exec(`INSERT INTO ${table} VALUES ('someone')`);
  }
  createTables(sql);
  const kept = sql.exec("SELECT name FROM sqlite_master WHERE type = 'table'").toArray();
  assert.deepEqual(
    kept.filter(({ name }) => tables.includes(name)),
    [],
  );
});

test("only the first message to Claude asks to be set up, and later ones ask to continue", () => {
  assert.match(writeSetupRequest(SITE), /^Set me up on Inter-Account Agents\./);
  for (const step of /** @type {const} */ ([
    "connect_chat",
    "connect_background",
    "save_task",
    "test_task",
    "fix_token",
    "fix_task",
    "fix_guard",
  ])) {
    const guide = describeSetupStep(step, SITE);
    assert.ok(guide !== null);
    const { text } = guide.claude ?? guideSetupRequest(SITE, guide, []);
    assert.match(
      text,
      step === "connect_chat"
        ? /^Set me up on Inter-Account Agents\./
        : /^Continue setting me up on Inter-Account Agents\./,
      step,
    );
  }
});

test("setup explains both connectors before anyone adds one, and each names itself again", async () => {
  const { server, env, browse, ada } = createTestWebsite();
  env.VERSION.tag = SITE.release;
  const read = async (path = "/setup") =>
    (await (await browse(ada, path)).text())
      .replaceAll("&#39;", "'")
      .replaceAll("&quot;", '"')
      .replace(/\s+/g, " ");
  const { title, instructions, chat, background, limits, button } = CONNECTORS_INTRODUCTION;
  const introduction = await read();
  assert.ok(introduction.includes(`<h1>${title}</h1>`));
  assert.match(introduction, /Setup, step 2 of 5/);
  for (const words of [...instructions, limits]) {
    assert.ok(introduction.includes(words), words);
  }
  for (const { name, text } of [chat, background]) {
    assert.ok(introduction.includes(`<strong>${name}</strong> ${text}</p>`), name);
  }
  assert.ok(introduction.indexOf(chat.text) < introduction.indexOf(background.text));
  assert.equal(introduction.match(/<svg class="picture"/g)?.length, 1);
  const { first, second } = CONNECTORS_PICTURE;
  for (const line of [first, second].flatMap((connector) => Object.values(connector).flat())) {
    assert.ok(introduction.includes(`>${line}</text>`), line);
  }
  const guide = `${REPOSITORY}/blob/${SITE.release}/docs/how-it-works.md`;
  assert.ok(introduction.includes(`href="${guide}"`), "the guide has the details");
  assert.doesNotMatch(introduction, /Add to Claude/, "one thing at a time");
  assert.match(introduction, new RegExp(`href="/setup\\?add=first" ?>${button}<`));

  assert.match(await read("/setup?add=first"), /Human-prompted messaging, the first of your two/);
  server.run(server.ada, "page", "saveConnection", { door: "chat" });
  for (const path of ["/setup", "/setup?add=first"]) {
    assert.match(await read(path), /Autonomous messaging, the second of your two/, path);
  }
});

test("only the page before the first connector explains both, and no later page leads back", async () => {
  const { server, browse, ada } = createTestWebsite();
  const task = { fireUrl: "https://api.anthropic.com/v1/claude_code/routines/trig_1/fire" };
  const read = async (/** @type {string} */ path) => (await browse(ada, path)).text();
  assert.equal((await read("/setup")).match(/<svg\s+class="picture"/g)?.length, 1);
  const steps = [
    () => {},
    () => server.run(server.ada, "page", "saveConnection", { door: "chat" }),
    () => server.run(server.ada, "page", "saveConnection", { door: "background" }),
    () => server.run(server.ada, "page", "saveWakeSettings", { ...task, sealedKey: "x" }),
    () => finishSetup(server, server.ada),
  ];
  for (const [index, takeStep] of steps.entries()) {
    takeStep();
    for (const path of ["/setup?add=first", "/setup", "/setup?show=connectors"]) {
      // An address from before this change shows the step someone is on, never a dead end.
      if (index === 0 && path !== "/setup?add=first") continue;
      const page = await read(path);
      assert.doesNotMatch(page, /two connectors work|show=connectors/, `${index} ${path}`);
      assert.doesNotMatch(page, /<svg\s+class="picture"/, `${index} ${path}`);
    }
  }
});

test("Claude explains the connectors in the same words as the setup page", () => {
  const guide = readFileSync("docs/join.md", "utf8");
  const { instructions, chat, background, limits, button } = CONNECTORS_INTRODUCTION;
  const [second] = describeSetupStep("connect_background", SITE)?.instructions ?? [];
  for (const words of [
    ...instructions,
    ...[chat, background].map(({ name, text }) => `**${name}** ${text}`),
    `For example, tell Claude "${CONNECTORS_PICTURE.first.request.join(" ")}".`,
    limits,
    second,
  ]) {
    assert.ok(guide.includes(`> ${words}`), words);
  }
  assert.ok(guide.includes(`select **${button}**`));
});

test("setup says why each part is needed, on the page and in the same words from Claude", () => {
  const guide = readFileSync("docs/join.md", "utf8");
  const [whyTask, whyEnvironment] = describeSetupStep("save_task", SITE)?.instructions ?? [];
  const [whyTest] = describeSetupStep("wait_for_test", SITE)?.instructions ?? [];
  const [whyConnectorAndToken] = describeTaskConnection("trig_1").instructions;
  assert.match(whyTask, /starts by itself when it's your Claude's turn/);
  assert.match(whyEnvironment, /tries to trick it finds no other tools to use/);
  assert.match(
    whyConnectorAndToken,
    /connector lets your task read and send .* lets the server start it/,
  );
  assert.match(whyTest, /checks that/);
  for (const reason of [whyTask, whyEnvironment, whyConnectorAndToken, whyTest]) {
    assert.ok(guide.includes(reason), reason);
  }
  assert.equal(describeSetupStep("test_task", SITE)?.instructions[0], whyTest);
});

test("Claude says why before each step, and what someone loses with an old task", () => {
  const guide = readFileSync("docs/join.md", "utf8");
  assert.match(guide, /\*\*Say why before each step\.\*\*/);
  assert.match(
    guide,
    /May I delete it[^"]*You lose [^"]*You keep your conversations, reports, and/,
  );
});

test("the setup page loads again by itself only while the next step happens somewhere else", async () => {
  const { server, browse, ada } = createTestWebsite();
  const readRefresh = async (path = "/setup") => (await browse(ada, path)).headers.get("Refresh");
  assert.equal(await readRefresh(), null, "nothing moves while someone reads");
  assert.equal(await readRefresh("/setup?add=first"), "10");
  assert.equal(await readRefresh("/setup?check=off"), null);
  assert.equal(await readRefresh("/setup?help=on"), null, "nothing moves while someone reads");
  assert.equal(await readRefresh("/"), null);
  server.run(server.ada, "page", "saveConnection", { door: "chat" });
  assert.equal(await readRefresh(), "10");
  server.run(server.ada, "page", "saveConnection", { door: "background" });
  assert.equal(await readRefresh(), null, "a form here would lose what someone has typed");
});

test("making the task starts with a session that has the message filled in", async () => {
  const guide = describeSetupStep("save_task", SITE);
  const link = guide?.claude?.link.href ?? "";
  assert.ok(
    link.startsWith("https://claude.ai/code/new?q=Continue%20setting%20me%20up%20on"),
    link,
  );
  assert.equal(new URL(link).searchParams.get("q"), guide?.claude?.text);
  assert.match(
    guide?.claude?.text ?? "",
    /I've joined, and I'm on step 4: Make the background task\. Please make the task and its environment for me, with the setup script from that guide\.$/,
  );
  assert.doesNotMatch(writeSetupRequest(SITE), /I've joined/, "a friend who is invited hasn't");
});

test("the setup page leads through the connectors, with one button each and no new session", async () => {
  const { server, browse, ada } = createTestWebsite();
  const read = async (path = "/setup") => (await browse(ada, path)).text();
  for (const [door, path] of /** @type {const} */ ([
    ["chat", "/setup?add=first"],
    ["background", "/setup"],
  ])) {
    const page = await read(path);
    assert.match(page, /Click <strong>Add<\/strong>[^]*Add to Claude[^]*Show me what to try/);
    assert.doesNotMatch(page, /Open Claude with this message/);
    const help = await read("/setup?help=on");
    assert.match(help, /If no pop-up opens[^]*Server URL[^]*Name[^]*Back to the step/);
    assert.ok(help.includes(`href="${path}">Back to the step`), "not back to the explanation");
    const address = path.replace("?", "\\?");
    const checkLinks = `href="${address}"\\s*>Check now</a\\s*>\\s*<a href="/setup\\?check=off"\\s*>Stop checking`;
    assert.match(page, new RegExp(checkLinks));
    const stopped = await read("/setup?check=off");
    assert.match(stopped, /Add to Claude/);
    assert.match(stopped, new RegExp(`href="${address}"\\s*>Check again`));
    assert.match(help, /Open Claude with this message/, "Claude can still help");
    server.run(server.ada, "page", "saveConnection", { door });
  }
});

test("Claude makes the task, and by hand is there for someone who'd rather not", async () => {
  const { server, browse, ada } = createTestWebsite();
  for (const door of /** @type {const} */ (["chat", "background"])) {
    server.run(server.ada, "page", "saveConnection", { door });
  }
  const read = async (path = "/setup") => (await browse(ada, path)).text();
  const page = await read();
  assert.match(
    page,
    /Open Claude with this message[^]*href="\/setup\?task=ready"\s*>Connect the task[^]*href="\/setup\?by=hand"\s*>Show manual steps/,
  );
  assert.doesNotMatch(page, /name="key"/, "the token comes later, on a page of its own");
  for (const path of ["/setup", "/setup?by=hand"]) {
    assert.match(
      await read(path),
      /in a Claude project|inside a project/,
      "a project's tasks aren't locked",
    );
  }
  assert.match(await read("/setup?by=hand"), /name="fireUrl"[^]*name="key"[^]*Use Claude instead/);
});

test("the link Claude gives leads to its task, and leaves only the token to copy", async () => {
  const { submit, browse, ada } = createWebsiteWithClaude();
  const read = async (/** @type {string} */ task) =>
    (await browse(ada, `/setup?task=${encodeURIComponent(task)}`)).text();
  const page = await read("trig_01-a_B");
  assert.match(page, /<h1>Connect the background task<\/h1>/);
  assert.match(page, /href="https:\/\/claude\.ai\/code\/routines\/trig_01-a_B"[^>]*>Open the task/);
  const [, fireUrl] = /type="hidden" name="fireUrl" value="([^"]*)"/.exec(page) ?? [];
  assert.equal(fireUrl, "https://api.anthropic.com/v1/claude_code/routines/trig_01-a_B/fire");
  assert.ok(isFireUrl(fireUrl));
  assert.doesNotMatch(page, /Copy the <strong>Fire URL/);

  for (const odd of [
    "ready",
    "",
    "trig_",
    "trig_1/../../x",
    'trig_"><b>',
    `trig_${"a".repeat(96)}`,
  ]) {
    const page = await read(odd);
    assert.match(page, /name="fireUrl"\s+type="url"/, odd);
    assert.match(page, /href="https:\/\/claude\.ai\/code\/routines"/, odd);
    assert.ok(odd.length < 6 || !page.includes(odd), odd);
  }

  await submit(ada, "/do/save-wake-settings", { fireUrl, key: TASK.key });
  assert.match(await read("trig_1"), /Testing the background task/, "an old link does no harm");
});

test("the task is saved after its token and before the paste, and a silent task starts there", async () => {
  for (const task of ["trig_1", null]) {
    const steps = describeTaskConnection(task).steps.join(" ");
    assert.match(
      steps,
      /Add \*\*Autonomous messaging\*\*[^]*Generate token[^]*Save changes[^]*Paste the token/,
    );
    assert.doesNotMatch(steps, /Save changes[^]*Generate token/, "it's gray until then");
  }
  const { submit, browse, server, ada } = createWebsiteWithClaude();
  await submit(ada, "/do/save-wake-settings", TASK);
  server.passTime(LIMITS.taskTestMs);
  const page = await (await browse(ada, "/setup")).text();
  assert.match(
    page,
    /no connector saved[^]*Save changes[^]*Open my scheduled tasks[^]*Test background task again/,
  );
  assert.match(
    await (await browse(ada, "/setup?help=on")).text(),
    /changed the connector(&#39;|')s name[^]*usage left[^]*Open Claude with/,
  );
});

test("a waiting test can be replaced at once, and the old one can't end the new one", async () => {
  const { submit, browse, server, ada } = createWebsiteWithClaude();
  await submit(ada, "/do/save-wake-settings", TASK);
  const page = await (await browse(ada, "/setup")).text();
  assert.match(
    page,
    /Testing the background task[^]*Fixed something\?[^]*action="\/do\/test-task"/,
  );

  const older = server.run(ada.personId, "page", "startTaskTest").turnCode;
  const newer = server.run(ada.personId, "page", "startTaskTest").turnCode;
  server.run(ada.personId, "page", "failTaskTest", { code: older, status: "refused" });
  assert.equal(readStep(server, ada.personId), "wait_for_test");
  server.run(ada.personId, "page", "failTaskTest", { code: newer, status: "refused" });
  assert.equal(readStep(server, ada.personId), "fix_token");
});

test("the test in Settings has a place of its own, away from the empty fields", async () => {
  const { submit, browse, ada } = createWebsiteWithClaude();
  await submit(ada, "/do/save-wake-settings", TASK);
  const page = await (await browse(ada, "/settings")).text();
  assert.match(
    page,
    /<h2>Test the background task<\/h2>(?:(?!<h2>)[^])*action="\/do\/test-task"[^]*<h2>Replace the background/,
  );
});

test("the finished setup page is the same two steps for everyone", async () => {
  const { browse, server, ada, join } = createTestWebsite();
  const sam = join("Sam", "github:2");
  const read = async (/** @type {typeof ada} */ browser, path = "/setup") => {
    const page = await (await browse(browser, path)).text();
    return page.slice(page.indexOf("<main")).replaceAll("&#39;", "'").replaceAll("&quot;", '"');
  };
  finishSetup(server, ada.personId);
  finishSetup(server, sam.personId);
  const page = await read(ada);
  assert.equal(await read(sam), page);
  const start =
    /Tell Claude<\/strong> what to work on, such as "Work with \[name\] on\.\.\."[^]*Approve the brief<[^]*\[name\] gets a notification to approve theirs[^]*but if not, try "Use Human-prompted messaging to work with \[name\]'s Claude on/;
  assert.match(page, start);
  assert.doesNotMatch(
    page,
    /Invite|phone|[Tt]ell (the other person|\[name\])|See your conversations/,
  );
  assert.match(await read(ada, "/conversations"), start);

  server.openConversation(ada.personId, sam.personId);
  assert.match(await read(ada), /href="\/conversations"\s*>See your conversations/);
  assert.doesNotMatch(await read(ada, "/conversations"), /Start a conversation/);
});

test("a Claude that made the task hears which link to give", () => {
  const server = createTestServer();
  connectBoth(server, server.ada);
  const setup = describeSetup(server.run(server.ada, "chat", "readOverview"), SITE);
  assert.ok(setup?.instructions.join(" ").includes(`${ORIGIN}/setup?task=TASK_ID`));
  assert.ok(readFileSync("docs/join.md", "utf8").includes("> SERVER/setup?task=TASK_ID\n"));
});

test("the guide has Claude find out where someone is before it asks", () => {
  const guide = readFileSync("docs/join.md", "utf8");
  const start = guide.slice(guide.indexOf("## Find out where they are"));
  assert.ok(start.indexOf('search for "Human-prompted messaging"') < start.indexOf("call it"));
  assert.ok(start.indexOf("call it") < start.indexOf("ask whether they have already joined"));
});

test("someone adding a connector by hand hears the exact name to put over Claude's own idea", async () => {
  const { server, ada, browse } = createTestWebsite();
  const guide = readFileSync("docs/join.md", "utf8");
  for (const { door, name, path, step } of /** @type {const} */ ([
    {
      door: "chat",
      name: "Human-prompted messaging",
      path: "/mcp",
      step: "/setup?add=first",
    },
    {
      door: "background",
      name: "Autonomous messaging",
      path: "/background/mcp",
      step: "/setup",
    },
  ])) {
    const setup = describeSetup(server.run(server.ada, "chat", "readOverview"), SITE);
    const told = setup?.instructions.join(" ") ?? "";
    assert.ok(told.includes(`paste this server URL: ${ORIGIN}${path}. If Claude suggests`), told);
    assert.ok(told.includes(`replace it with exactly this one: ${name}.`), told);
    assert.match(guide, new RegExp(`exactly(?: this:)? \`${name}\``));
    assert.ok(guide.includes(`\`SERVER${path}\``));

    assert.equal(setup?.setup_page, ORIGIN + step);
    const page = await (await browse(ada, step)).text();
    const [, href] =
      /href="(https:\/\/claude\.ai\/customize[^"]+)"[^>]*>Add to Claude/.exec(page) ?? [];
    const { searchParams } = new URL(href.replaceAll("&amp;", "&"));
    assert.equal(searchParams.get("connectorName"), name);
    assert.equal(searchParams.get("connectorUrl"), ORIGIN + path);
    server.run(server.ada, "page", "saveConnection", { door });
  }
  // Followed from inside Claude, a link to its form didn't open it.
  assert.doesNotMatch(guide, /modal=add-custom-connector/);
});

test("the guide Claude is sent to is the one from the version the server runs", async () => {
  const { env, ada, browse, server } = createTestWebsite();
  env.VERSION.tag = SITE.release;
  const guide = `${REPOSITORY}/blob/${SITE.release}/docs/join.md`;
  server.run(server.ada, "page", "invitePerson", {
    name: "Sam",
    signInId: "github:2",
    username: "sam",
  });
  const joining = await (await browse(ada, "/people")).text();
  assert.ok(joining.includes(guide));
  for (const door of /** @type {const} */ (["chat", "background"])) {
    server.run(server.ada, "page", "saveConnection", { door });
  }
  for (const [path, file] of [
    ["/setup", "join.md"],
    ["/setup?by=hand", "background-guard.sh"],
  ]) {
    const page = await (await browse(ada, path)).text();
    assert.ok(page.includes(guide.replace("join.md", file)), path);
    assert.doesNotMatch(page, /blob\/main/, path);
  }
  assert.match(
    describeSetupStep("fix_guard", { ...SITE, release: "local" })?.claude?.text ?? "",
    /blob\/main\/docs\/join\.md/,
    "a build that names no public commit",
  );
});
