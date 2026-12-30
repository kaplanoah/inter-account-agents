import { existsSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";
import { startWebSession } from "../worker/src/core/web-sessions.js";
import { REPOSITORY } from "../worker/src/repository.js";
import { PUBLIC_FILES, answerRequest, createTestWebsite } from "./test-website.js";

const { readReturnPath } = await import("../worker/src/sign-in.js");

/**
 * @param {string} path
 * @param {RequestInit} [options]
 */
const askHealth = (path, options) =>
  answerRequest(
    new Request(`https://example.com${path}`, options),
    /** @type {any} */ ({ VERSION: { tag: "abc" } }),
    {
      now: 0,
      fetcher: fetch,
      executionContext: {},
      publicFiles: PUBLIC_FILES,
    },
  );

test("/health says the Worker is up", async () => {
  const response = await askHealth("/health");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, release: "abc" });
});

test("plain HTTP is sent to HTTPS, and anything it carried is refused", async () => {
  const ask = (/** @type {RequestInit} */ options) =>
    answerRequest(
      new Request("http://example.com/settings?a=b", options),
      /** @type {any} */ ({}),
      {
        now: 0,
        fetcher: fetch,
        executionContext: {},
        publicFiles: PUBLIC_FILES,
      },
    );
  const page = await ask({});
  assert.equal(page.status, 308);
  assert.equal(page.headers.get("Location"), "https://example.com/settings?a=b");
  assert.equal((await ask({ method: "POST", body: "secret" })).status, 403);
});

test("/health refuses anything but reading it", async () => {
  const response = await askHealth("/health", { method: "POST" });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get("Allow"), "GET, HEAD");
});

test("a stranger sees only the public pages, and is sent to sign in from anywhere else", async () => {
  const { browse } = createTestWebsite();
  const front = await browse(null, "/");
  assert.equal(front.status, 200);
  assert.match(await front.text(), /href="\/sign-in"/);
  for (const path of ["/settings", "/people", "/conversations/any", "/briefs/any", "/missing"]) {
    const response = await browse(null, path);
    assert.equal(response.status, 303, path);
    assert.match(response.headers.get("Location") ?? "", /^\/sign-in\?returnTo=/);
  }
});

test("only a page with text to copy runs a script, that one, and every page forbids framing and caching", async () => {
  const { server, browse, ada } = createTestWebsite();
  server.run(server.ada, "page", "invitePerson", {
    name: "Sam",
    signInId: "github:2",
    username: "sam",
  });
  for (const [person, path, hasScript] of /** @type {const} */ ([
    [null, "/", true],
    [null, "/use-claude", true],
    [null, "/link-system", true],
    [ada, "/", true],
    [ada, "/settings", true],
    [ada, "/people", true],
    [ada, "/setup", false],
    [ada, "/setup?help=on", true],
    [ada, "/conversations", false],
    [ada, "/conversations/any", false],
    [ada, "/missing", false],
  ])) {
    const response = await browse(person, path);
    const { headers } = response;
    const page = await response.text();
    const scripts = page.match(/<script[^>]*>/gi) ?? [];
    assert.deepEqual(scripts, hasScript ? ['<script src="/copy-button.js" defer>'] : [], path);
    assert.equal(/class="copy[ "]/.test(page), hasScript, path);
    const policy = headers.get("Content-Security-Policy") ?? "";
    assert.equal(
      policy,
      `default-src 'none'; ${hasScript ? "script-src https://inter-account-agents.example.com/copy-button.js; " : ""}style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`,
      path,
    );
    assert.equal(headers.get("Cache-Control"), "no-store");
    assert.equal(headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(headers.get("Cross-Origin-Resource-Policy"), "same-origin");
    assert.match(headers.get("Permissions-Policy") ?? "", /camera=\(\), geolocation=\(\)/);
    // Claude may wait for the Allow page in a pop-up, which this header would cut off from it.
    assert.equal(headers.get("Cross-Origin-Opener-Policy"), null);
  }
});

test("someone invited must accept who can read their messages before anything else", async () => {
  const { browse, submit, inviteOnly } = createTestWebsite();
  const sam = inviteOnly("Sam", "github:2");
  assert.match(await (await browse(sam, "/settings")).text(), /Before you join/);
  const refused = await submit(sam, "/do/pause", {});
  assert.equal(refused.status, 400);
  const joined = await submit(sam, "/do/accept-privacy", { returnTo: "/settings" });
  assert.equal(joined.headers.get("Location"), "/settings");
  assert.match(
    await (await browse(sam, "/conversations")).text(),
    /step 2 of 5[\s\S]*Connect your Claude/,
  );
});

test("a form from another website does nothing", async () => {
  const { server, submit, ada } = createTestWebsite();
  for (const origin of ["https://evil.example", "null", null]) {
    const response = await submit(ada, "/do/pause", {}, { origin });
    assert.equal(response.status, 400);
  }
  assert.equal(server.run(server.ada, "page", "readOverview").you.isPaused, false);
});

test("approving on the page starts the brief, and only its owner's page can", async () => {
  const { server, browse, submit, ada, join } = createTestWebsite();
  const sam = join("Sam", "github:2");
  const brief = server.run(server.ada, "chat", "proposeBrief", {
    friendId: sam.personId,
    topic: "Dinner",
    goal: "Agree on <b>a time</b>.",
  });
  const page = await (await browse(ada, `/briefs/${brief.id}`)).text();
  assert.match(page, /Agree on &lt;b&gt;a time&lt;\/b&gt;\./);
  assert.equal((await browse(sam, `/briefs/${brief.id}`)).status, 404);
  assert.equal((await submit(sam, "/do/approve-brief", { briefId: brief.id })).status, 404);
  await submit(ada, "/do/approve-brief", { briefId: brief.id });
  assert.equal(
    server.run(server.ada, "page", "readBrief", { briefId: brief.id }).status,
    "approved",
  );
});

test("a message is shown as text, never as HTML or a link", async () => {
  const { server, browse, ada, join } = createTestWebsite();
  const sam = join("Sam", "github:2");
  const conversationId = server.openConversation(server.ada, sam.personId);
  const text = '<img src=x onerror="alert(1)"> https://evil.example';
  server.run(sam.personId, "chat", "sendMessage", { conversationId, text });
  const page = await (await browse(ada, `/conversations/${conversationId}`)).text();
  assert.match(page, /&lt;img src=x onerror=&quot;alert\(1\)&quot;&gt; https:\/\/evil\.example/);
  assert.doesNotMatch(page, /<img|href="https:\/\/evil/);
});

test("ending a draft leads back to the conversations, since the draft is gone", async () => {
  const { server, submit, browse, ada, join } = createTestWebsite();
  const sam = join("Sam", "github:2");
  const { conversationId } = server.propose(ada.personId, sam.personId);
  const ended = await submit(ada, "/do/stop-conversation", { conversationId });
  assert.equal(ended.headers.get("Location"), "/conversations");
  assert.equal((await browse(ada, `/conversations/${conversationId}`)).status, 404);
});

test("the off switch works from the page of conversations", async () => {
  const { server, submit, ada } = createTestWebsite();
  await submit(ada, "/do/pause", {});
  assert.equal(server.run(server.ada, "page", "readOverview").you.isPaused, true);
  await submit(ada, "/do/unpause", {});
  assert.equal(server.run(server.ada, "page", "readOverview").you.isPaused, false);
});

test("only the host has the people page", async () => {
  const { browse, submit, ada, join } = createTestWebsite();
  const sam = join("Sam", "github:2");
  assert.equal((await browse(ada, "/people")).status, 200);
  assert.equal((await browse(sam, "/people")).status, 400);
  const invited = await submit(sam, "/do/invite-person", { username: "eve", name: "Eve" });
  assert.equal(invited.status, 400);
});

test("a background Claude's key is kept encrypted, and only a real Fire URL is accepted", async () => {
  const { server, submit, ada } = createTestWebsite();
  const key = "example-token-value";
  for (const fireUrl of [
    "https://evil.example/v1/claude_code/routines/trig_1/fire",
    "https://api.anthropic.com.evil.example/v1/claude_code/routines/trig_1/fire",
    "http://api.anthropic.com/v1/claude_code/routines/trig_1/fire",
    "https://api.anthropic.com/v1/claude_code/routines/../../messages/fire",
    "https://api.anthropic.com/v1/claude_code/routines/trig_1/fire?x=1",
  ]) {
    assert.equal((await submit(ada, "/do/save-wake-settings", { fireUrl, key })).status, 400);
  }
  const fireUrl = "https://api.anthropic.com/v1/claude_code/routines/trig_1/fire";
  await submit(ada, "/do/save-wake-settings", { fireUrl, key });
  const [saved] = server.sql.exec("SELECT * FROM wake_settings").toArray();
  assert.equal(saved.fire_url, fireUrl);
  assert.doesNotMatch(saved.sealed_key, /example/);
});

test("browsers are told to say where a form came from, and other websites nothing", async () => {
  const { browse } = createTestWebsite();
  const response = await browse(null, "/");
  // With "no-referrer", browsers send forms with no origin and every button is refused.
  assert.equal(response.headers.get("Referrer-Policy"), "same-origin");
});

test("nothing leads from here to another website after signing in", () => {
  const origin = "https://inter-account-agents.example.com";
  for (const path of [
    "https://evil.example/",
    "//evil.example/",
    "/\\evil.example/",
    "/.//evil.example/",
    "javascript:alert(1)",
    "settings",
    null,
  ]) {
    assert.equal(readReturnPath(path, origin), "/conversations", String(path));
  }
  assert.equal(readReturnPath("/briefs/1?a=b", origin), "/briefs/1?a=b");
});

test("the host sees whose GitHub account it is before inviting them", async () => {
  const website = createTestWebsite(async () =>
    Response.json({ id: 42, type: "User", login: "Samantha" }),
  );
  const { ada, browse, submit } = website;
  const invitation = { username: "samantha", name: "Sam" };
  const found = await (await submit(ada, "/do/find-person", invitation)).text();
  assert.match(found, /href="https:\/\/github\.com\/Samantha"/);
  assert.match(found, /Invite @Samantha/);
  assert.doesNotMatch(await (await browse(ada, "/people")).text(), /Samantha/);
  await submit(ada, "/do/invite-person", invitation);
  assert.match(await (await browse(ada, "/people")).text(), /github\.com\/Samantha/);
});

test("signing out everywhere ends every browser's session, and nobody else's", async () => {
  const { server, ada, join, browse, submit } = createTestWebsite();
  const sam = join("Sam", "github:2");
  const elsewhere = { personId: server.ada, token: startWebSession(server.context, server.ada) };
  await submit(ada, "/do/sign-out-everywhere", {});
  for (const browser of [ada, elsewhere]) {
    assert.equal((await browse(browser, "/settings")).status, 303);
  }
  assert.equal((await browse(sam, "/settings")).status, 200);
});

test("a report comes with a fixed message for Claude, not one the report wrote", async () => {
  const { server, ada, join, browse } = createTestWebsite();
  const { personId: sam } = join("Sam", "github:2");
  server.connectBackground(server.ada);
  const conversationId = server.openConversation(server.ada, sam);
  const [{ code }] = server.wake();
  server.openTurn(server.ada, code);
  server.run(server.ada, "background", "finishTurn", {
    code,
    outcome: "done",
    note: "Friday.",
    nextStep: "Put it in your calendar.",
  });
  const page = await (await browse(ada, `/conversations/${conversationId}`)).text();
  assert.match(page, /don&#39;t paste it to a Claude|don't paste it to a Claude/);
  assert.match(
    page,
    new RegExp(`help me with the next step for conversation\\s+${conversationId}`),
  );
});

test("the privacy and security pages are the files on GitHub, in the version that runs", async () => {
  const { env, browse } = createTestWebsite();
  const askWhere = async (/** @type {string} */ path) => {
    const response = await browse(null, path);
    assert.equal(response.status, 303);
    return response.headers.get("Location");
  };
  assert.equal(await askWhere("/privacy"), `${REPOSITORY}/blob/main/docs/privacy.md`);
  env.VERSION.tag = "0123456789ab";
  assert.equal(await askWhere("/privacy"), `${REPOSITORY}/blob/0123456789ab/docs/privacy.md`);
  assert.equal(await askWhere("/security"), `${REPOSITORY}/blob/0123456789ab/docs/security.md`);
});

test("people find those pages before they sign in and before they join", async () => {
  const { browse, inviteOnly } = createTestWebsite();
  for (const browser of [null, inviteOnly("Sam", "github:2")]) {
    const page = await (await browse(browser, "/")).text();
    assert.match(page, /href="\/privacy"/);
    assert.match(page, /href="\/security"/);
  }
});

test("nobody joins without the full privacy notice, and other pages link to the details", async () => {
  const { browse, ada, inviteOnly } = createTestWebsite();
  const full = /Leave out passwords/;
  const joinPage = (await (await browse(inviteOnly("Sam", "github:2"), "/setup")).text()).replace(
    /\s+/g,
    " ",
  );
  assert.match(
    joinPage,
    /<p> Ada runs the server and Ada&#39;s account can technically read everything on it, including/,
  );
  assert.match(joinPage, /Per the <a href="\/privacy">privacy policy<\/a>, Ada can change that/);
  assert.match(joinPage, full);
  assert.match(
    (await (await browse(ada, "/settings")).text()).replace(/\s+/g, " "),
    /<p> Ada runs the server and Ada&#39;s account can technically read everything on it\. More about/,
  );
  for (const [browser, path] of /** @type {const} */ ([
    [null, "/"],
    [ada, "/settings"],
  ])) {
    const page = await (await browse(browser, path)).text();
    assert.doesNotMatch(page, full);
    assert.match(page, /href="\/privacy"[\s\S]*href="\/security"/);
  }
});

test("the host sets how long conversations are kept, and everyone is told the length", async () => {
  const { server, browse, submit, ada, join, inviteOnly } = createTestWebsite();
  const sam = join("Sam", "github:2");
  const eve = inviteOnly("Eve", "github:3");
  const read = async (/** @type {typeof ada | null} */ browser, /** @type {string} */ path) =>
    (await (await browse(browser, path)).text()).replace(/\s+/g, " ");
  const draft = { friendId: sam.personId, topic: "Dinner", goal: "Pick a time." };
  const old = server.run(ada.personId, "chat", "proposeBrief", draft);

  assert.match(
    await read(eve, "/setup"),
    /deleted 180 days after it's sent[\s\S]*deleted 180 days after the conversation ends[\s\S]*between 30 and 365 days/,
  );
  assert.equal((await submit(sam, "/do/set-conversation-life", { days: "60" })).status, 400);
  for (const days of ["", "29", "366", "many"]) {
    assert.equal((await submit(ada, "/do/set-conversation-life", { days })).status, 400, days);
  }
  const saved = await submit(ada, "/do/set-conversation-life", { days: "60" });
  assert.equal(saved.headers.get("Location"), "/people");

  assert.match(await read(ada, "/people"), /name="days"[^>]*value="60"/);
  assert.match(await read(eve, "/setup"), /deleted 60 days after it's sent/);
  assert.match(await read(null, "/llms.txt"), /deleted 60 days after it's sent/);
  const recent = server.run(ada.personId, "chat", "proposeBrief", draft);
  assert.match(await read(ada, `/briefs/${old.id}`), /deleted 180 days after it's sent/);
  assert.match(await read(ada, `/briefs/${recent.id}`), /deleted 60 days after it's sent/);
  assert.match(
    await read(ada, `/conversations/${recent.conversationId}`),
    /deleted 60 days after it's sent/,
  );
});

test("an agent can read who runs the server, which code, and where to check", async () => {
  const { env, browse } = createTestWebsite();
  env.VERSION.tag = "0123456789ab";
  const response = await browse(null, "/llms.txt");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("Content-Type") ?? "", /^text\/plain/);
  const text = await response.text();
  assert.match(
    text,
    /Ada runs the server and Ada's account can technically read everything on it\./,
  );
  assert.match(text, /inter-account-agents\/tree\/0123456789ab$/m);
  assert.match(text, /wrote them about itself, so they check it against GitHub and Cloudflare/);
  const paths = [...text.matchAll(/\/blob\/0123456789ab\/([^)]+)\)/g)].map(([, path]) => path);
  assert.ok(paths.includes("docs/privacy.md") && paths.includes("docs/security.md"));
  for (const path of paths) assert.ok(existsSync(path), path);
});

test("a server that isn't on a public commit tells an agent so", async () => {
  const { browse } = createTestWebsite();
  assert.match(await (await browse(null, "/llms.txt")).text(), /names no public commit/);
});
