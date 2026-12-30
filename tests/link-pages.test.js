import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  CARD_PATH,
  fetchSystemFacts,
  writeCard,
  writeFingerprint,
} from "../worker/src/link/link-card.js";
import { findOpenLink, pauseLink } from "../worker/src/link/links.js";
import { LINK_LIMITS } from "../worker/src/link/link-limits.js";
import { saveLinkReport } from "../worker/src/link/link-reports.js";
import { openOwnKey } from "../worker/src/link/own-system.js";
import { LIMITS } from "../worker/src/core/limits.js";
import { readLinkMessage } from "../worker/src/link/link-content.js";
import {
  LINK_EXTENSION,
  makeLinkMessage,
  openLinkMessage,
} from "../worker/src/link/link-messages.js";
import { finishSetup } from "./test-server.js";
import { createTestWebsite } from "./test-website.js";

const ORIGIN = "https://inter-account-agents.example.com";
const ADDRESS = "https://sam.example.org/a2a";
const samsSigningKey = await openOwnKey("s".repeat(32));
const { publicKey: samsKey } = samsSigningKey;
const SAMS_KEY = writeFingerprint(samsKey);

/** The website, GitHub, Sam's system, and a browser that keeps its cookies. */
function createLinkingWebsite() {
  /** Who signs in at GitHub next. */
  const github = { id: 2, login: "sam", type: "User" };
  /** @type {string[]} */
  const asked = [];
  const website = createTestWebsite(
    /** @type {any} */ (
      async (/** @type {string} */ address) => {
        asked.push(String(address));
        if (address.endsWith("/access_token")) return Response.json({ access_token: "token" });
        if (address.startsWith("https://api.github.com/users/")) {
          return Response.json({ id: 2, login: "sam", type: "User" });
        }
        if (address.startsWith("https://api.github.com/")) return Response.json(github);
        assert.equal(address, `https://sam.example.org${CARD_PATH}`);
        return Response.json(writeCard({ name: "sams", address: ADDRESS, publicKey: samsKey }));
      }
    ),
  );
  /** @type {Map<string, string>} */
  const cookies = new Map();
  /** @param {string} path @param {{ method?: string, body?: URLSearchParams, headers?: Record<string, string> }} [options] */
  const open = async (path, { headers = {}, ...options } = {}) => {
    const Cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const answer = await website.visit(null, path, {
      ...options,
      headers: { ...headers, Cookie },
    });
    for (const cookie of answer.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(cookie) ?? [];
      cookies.set(name, value);
    }
    return answer;
  };
  /** @param {string} path @param {Record<string, string>} fields @param {string} [origin] */
  const press = (path, fields, origin = ORIGIN) =>
    open(path, { method: "POST", body: new URLSearchParams(fields), headers: { Origin: origin } });
  const signIn = async () => {
    const begun = await open("/link/sign-in");
    const state = new URL(begun.headers.get("Location") ?? "").searchParams.get("state");
    return open(`/sign-in/callback?code=1&state=${state}`);
  };
  const { ada, submit, browse } = website;
  /** Makes a link to send, and gives what the page shows. */
  const offer = async () => {
    const fields = { name: "Sam's system", address: ADDRESS, username: "sam" };
    const text = await (await submit(ada, "/do/link-system", fields)).text();
    const [, path] = /https:\/\/[^/]+(\/link\?offer=[\w-]+)/.exec(text) ?? [];
    const [, linkId] = /\/systems\/([\w-]+)/.exec(text) ?? [];
    assert.ok(path && linkId, text);
    return { path, linkId };
  };
  const readHost = async (/** @type {string} */ path) => (await browse(ada, path)).text();
  return { ...website, github, asked, cookies, open, press, signIn, offer, readHost };
}

/** @param {string} text @param {string} name */
const readField = (text, name) =>
  new RegExp(`name="${name}"\\s+value="([^"]+)"`).exec(text)?.[1] ?? "";

test("two owners link their systems from start to end", async () => {
  const website = createLinkingWebsite();
  const { open, press, signIn, offer, readHost, submit, ada, server, cookies } = website;
  const { path, linkId } = await offer();
  assert.match(await readHost(`/systems/${linkId}`), /Waiting for @sam/);

  const opened = await open(path);
  assert.equal(opened.headers.get("Location"), "/link", "the token leaves the address");
  const before = await (await open("/link")).text();
  assert.match(before, /Ada/);
  assert.doesNotMatch(before, /sam\b|sams|example\.org|<form method="post" action="\/link/i);

  assert.equal((await signIn()).headers.get("Location"), "/link");
  assert.equal(cookies.has("__Host-session"), false, "it signs nobody in");
  const shown = await (await open("/link")).text();
  const { publicKey } = await openOwnKey("x".repeat(32));
  for (const fact of [ADDRESS, `${ORIGIN}/a2a`, writeFingerprint(publicKey), linkId]) {
    assert.ok(shown.includes(fact), fact);
  }
  assert.doesNotMatch(shown, /<script/);
  const holdsKey = (/** @type {string} */ text) =>
    text.includes(SAMS_KEY) || text.includes(samsKey.x);
  assert.equal(holdsKey(shown), false, "or they could copy it from here");

  const shownHash = readField(shown, "shownHash");
  const wrong = await press("/link/confirm", { key: "0000", shownHash });
  assert.equal(wrong.status, 400);
  const refusal = await wrong.text();
  assert.match(refusal, /Nothing was confirmed/);
  assert.equal(holdsKey(refusal), false);
  assert.match(await readHost(`/systems/${linkId}`), /Waiting for @sam/);

  await press("/link/confirm", { key: ` ${SAMS_KEY.toUpperCase()}\n`, shownHash });
  const confirmed = await (await open("/link")).text();
  assert.match(confirmed, /You&#39;ve confirmed your system/);
  assert.ok(confirmed.includes(publicKey.x) && confirmed.includes(linkId));
  assert.equal(findOpenLink(server.context, linkId), null);

  const page = await readHost(`/systems/${linkId}`);
  assert.doesNotMatch(page, /<script/);
  assert.ok(page.includes(SAMS_KEY));
  const answer = await submit(ada, "/do/confirm-system", {
    linkId,
    offerId: readField(page, "offerId"),
    shownHash: readField(page, "shownHash"),
  });
  assert.equal(answer.headers.get("Location"), `/systems/${linkId}`);
  assert.equal(findOpenLink(server.context, linkId)?.link.publicKey.x, samsKey.x);
  assert.match(await readHost("/systems"), /Linked</);
  assert.match(await (await open("/link")).text(), /Your systems are linked/);

  const again = await submit(ada, "/do/link-system-again", { linkId, address: ADDRESS });
  assert.match(await again.text(), /Send this to @sam/);
});

test("the wrong account sees nothing of the link, and can't press its buttons", async () => {
  const { open, press, signIn, offer, github, server } = createLinkingWebsite();
  const { path, linkId } = await offer();
  await open(path);
  github.id = 3;
  await signIn();
  const answer = await open("/link");
  assert.equal(answer.status, 400);
  const text = await answer.text();
  assert.match(text, /another GitHub account/);
  assert.ok(text.includes('href="/link/sign-in"'));
  assert.doesNotMatch(text, /sam/i);
  for (const button of ["confirm", "reject"]) {
    assert.equal((await press(`/link/${button}`, { key: SAMS_KEY })).status, 400);
  }
  const [offered] = server.sql.exec("SELECT * FROM link_offers").toArray();
  assert.deepEqual(
    [offered.link_id, offered.other_confirmed_at, offered.ended_at],
    [linkId, null, null],
  );
});

test("the other owner says that the keys don't match, and the host sees that", async () => {
  const { open, press, signIn, offer, readHost } = createLinkingWebsite();
  const { path, linkId } = await offer();
  await open(path);
  await signIn();
  const shownHash = readField(await (await open("/link")).text(), "shownHash");
  assert.match(await (await press("/link/reject", { shownHash })).text(), /Nothing was linked/);
  assert.match(await readHost(`/systems/${linkId}`), /says this isn't their system's key/);
  await open(path);
  assert.equal((await open("/link")).status, 404);
});

test("signing in for a link and signing in as a member can't stand in for each other", async () => {
  const { open, press, signIn, offer, cookies, server } = createLinkingWebsite();
  const { path } = await offer();
  await open(path);
  // Someone who is a member too.
  server.invite("Sam", "github:2");
  await signIn();
  assert.equal(cookies.has("__Host-session"), false);
  assert.equal((await open("/conversations")).status, 303);
  const sealed = cookies.get("__Host-link-account") ?? "";
  cookies.delete("__Host-link-account");
  cookies.set("__Host-session", sealed);
  assert.match((await open("/conversations")).headers.get("Location") ?? "", /^\/sign-in/);
  assert.match(await (await open("/link")).text(), /Sign in with GitHub/);
  assert.equal((await press("/link/confirm", {})).headers.get("Location"), "/link");
});

test("the sign-in for a link lasts half an hour, and can't be made up", async () => {
  const { open, signIn, offer, cookies, server } = createLinkingWebsite();
  await open((await offer()).path);
  await signIn();
  assert.match(await (await open("/link")).text(), /Is this your system/);
  server.passTime(30 * 60_000);
  assert.match(await (await open("/link")).text(), /Sign in with GitHub/);
  cookies.set("__Host-link-account", "made-up");
  assert.match(await (await open("/link")).text(), /Sign in with GitHub/);
});

test("a link that was never made and one that ran out look the same", async () => {
  const { open, offer, server, press, asked } = createLinkingWebsite();
  await open("/link?offer=never-made-by-this-server");
  const unknown = await open("/link");
  await open((await offer()).path);
  server.passTime(3 * 24 * 60 * 60_000);
  const old = await open("/link");
  assert.deepEqual([unknown.status, old.status], [404, 404]);
  assert.equal(await unknown.text(), await old.text());
  assert.equal((await press("/link/confirm", {}, "https://evil.example")).status, 400);
  assert.ok(asked.length > 0);
});

test("nobody but the host reaches the pages for linked systems", async () => {
  const { join, browse, submit, ada, asked, readHost } = createLinkingWebsite();
  const eve = join("Eve", "github:3");
  for (const path of ["/systems", "/systems/any", "/systems/any/messages"]) {
    assert.equal((await browse(eve, path)).status, 400);
    assert.match((await browse(null, path)).headers.get("Location") ?? "", /^\/sign-in/);
  }
  const fields = { name: "Eve's", address: ADDRESS, username: "sam", linkId: "any" };
  for (const action of [
    "link-system",
    "link-system-again",
    "confirm-system",
    "resume-system",
    "write-to-system",
    "let-claude-answer",
    "stop-answering",
  ]) {
    const answer = await submit(eve, `/do/${action}`, {
      ...fields,
      offerId: "",
      shownHash: "",
      reason: "",
      text: "Hello",
      kind: "say",
    });
    assert.equal(answer.status, 400, action);
  }
  assert.deepEqual(asked, [], "the server calls nobody for them");
  assert.equal((await browse(ada, "/systems/any")).status, 404);
  assert.equal((await browse(ada, "/systems/any/messages")).status, 404);
  assert.match(await readHost("/systems"), /Link a system/);
});

test("everyone can read the server's card, which names nobody else", async () => {
  const { visit, offer } = createLinkingWebsite();
  const before = await (await visit(null, CARD_PATH)).json();
  await offer();
  const answer = await visit(null, CARD_PATH);
  assert.deepEqual(await answer.json(), before);
  const { publicKey } = await openOwnKey("x".repeat(32));
  assert.deepEqual(before, writeCard({ name: "ada", address: `${ORIGIN}/a2a`, publicKey }));
  assert.doesNotMatch(JSON.stringify(before), /"d"/);
  assert.equal((await visit(null, CARD_PATH, { method: "POST" })).status, 405);
});

test("the guide's own card and message are what the server accepts", async () => {
  const guide = readFileSync("docs/link.md", "utf8");
  const read = (/** @type {string} */ name) =>
    JSON.parse(guide.split(`\`\`\`json ${name}\n`)[1].split("```")[0]);
  const card = read("card");
  const { url } = card.supportedInterfaces[0];
  const fetcher = /** @type {any} */ (async () => Response.json(card));
  const { name, publicKey } = await fetchSystemFacts(url, fetcher);
  assert.ok(guide.includes(`The key above is \`${writeFingerprint(publicKey)}\``));
  const message = read("message");
  const [details] = /** @type {any[]} */ (Object.values(message.metadata));
  const connectionId = details.connection_id;
  const link = { connectionId, sender: name, receiver: details.to, publicKey };
  const now = Date.parse(details.sent_at);
  assert.equal((await openLinkMessage(message, { link, now })).isAccepted, true);
  message.parts[0].text += "!";
  assert.equal((await openLinkMessage(message, { link, now })).isAccepted, false);
});

test("a link that wasn't confirmed before the database was put back shows a way on", async () => {
  const { env, offer, open, signIn, press, readHost, submit, ada } = createLinkingWebsite();
  const { path, linkId } = await offer();
  await env.OAUTH_KV.put("link-mark", "from-after-that-time");
  assert.match(await readHost(`/systems/${linkId}`), /delete the system below/);
  await open(path);
  await signIn();
  const shownHash = readField(await (await open("/link")).text(), "shownHash");
  await press("/link/confirm", { key: SAMS_KEY, shownHash });
  const page = await readHost(`/systems/${linkId}`);
  assert.match(page, /delete the system below/);
  assert.match(page, /action="\/do\/delete-system"/);
  assert.doesNotMatch(page, /Make a new link|resume-system|confirm-system/);
  await submit(ada, "/do/delete-system", { linkId });
  await offer();
});

/** @param {ReturnType<typeof createLinkingWebsite>} website */
async function linkSystems(website) {
  const { open, press, signIn, offer, readHost, submit, ada } = website;
  const { path, linkId } = await offer();
  await open(path);
  await signIn();
  const shownHash = readField(await (await open("/link")).text(), "shownHash");
  await press("/link/confirm", { key: SAMS_KEY, shownHash });
  const page = await readHost(`/systems/${linkId}`);
  await submit(ada, "/do/confirm-system", {
    linkId,
    offerId: readField(page, "offerId"),
    shownHash: readField(page, "shownHash"),
  });
  return linkId;
}

/**
 * A message from Sam's system, as if it had just come.
 * @param {ReturnType<typeof createLinkingWebsite>} website
 * @param {string} linkId
 * @param {{ text: string, from?: any }} words
 */
async function receiveFromSam({ server, env }, linkId, { text, from }) {
  const link = findOpenLink(server.context, linkId) ?? assert.fail("The link should be open.");
  const received = await makeLinkMessage(
    {
      messageId: crypto.randomUUID(),
      contextId: link.threadId,
      text,
      sentAt: server.context.now,
      details: {
        connection_id: linkId,
        terms_version: link.termsVersion,
        sequence: 1,
        from: {
          orchestration: link.link.sender,
          author: { type: "agent", id: "helper" },
          ...from,
        },
        to: link.link.receiver,
        kind: "say",
      },
    },
    samsSigningKey,
  );
  const answer = await env.STORE.getByName("").receiveLinkMessage(received);
  assert.ok(answer.isAccepted, JSON.stringify(answer));
}

test("the host reads what a system sent, and writes back under their own name", async () => {
  const website = createLinkingWebsite();
  const { submit, ada, readHost, server, linkKeys } = website;
  const linkId = await linkSystems(website);
  const path = `/systems/${linkId}/messages`;
  assert.ok((await readHost(`/systems/${linkId}`)).includes(`href="${path}"`));
  assert.match(await readHost(path), /There are none/);

  await receiveFromSam(website, linkId, {
    text: "<b>Is Thursday free?</b>",
    from: { on_behalf_of: { type: "person", github_id: 2, name: "Sam <i>" } },
  });
  const received = await readHost(path);
  assert.match(received, /&lt;b&gt;Is Thursday free\?&lt;\/b&gt;/);
  assert.match(received, /Sam&#39;s system: “helper”, for “Sam &lt;i&gt;”/);
  assert.doesNotMatch(received, /<script/);

  const fields = { linkId, text: "Yes, after four.", kind: "ask" };
  const answer = await submit(ada, "/do/write-to-system", fields);
  assert.equal(answer.headers.get("Location"), path);
  const sent = await readHost(path);
  assert.match(sent, /Your side: “Ada”,[^]*?wants an answer, not delivered yet/);
  assert.ok(sent.indexOf("Thursday") < sent.indexOf("after four"), "oldest first");

  const [{ body, message_id: messageId }] = server.sql
    .exec("SELECT body, message_id FROM link_messages WHERE direction = 'out'")
    .toArray();
  const context = { ...server.context, findKey: linkKeys.find };
  const stored = readLinkMessage(context, { linkId, direction: "out", messageId }, body);
  const details = JSON.parse(stored ?? "").metadata[LINK_EXTENSION];
  assert.deepEqual(details.from.author, { type: "person", github_id: 1, name: "Ada" });
  assert.equal(details.kind, "ask");
  const logged = server.sql.exec("SELECT via FROM link_log WHERE action = 'send_message'");
  assert.deepEqual(
    logged.toArray().map(({ via }) => via),
    ["page"],
  );

  const failures = /** @type {const} */ ([
    ["EXPIRED", /not delivered: it couldn.*t be delivered within a day/],
    ["<b>theirs</b>", /not delivered: the other system refused it/],
  ]);
  for (const [reason, words] of failures) {
    server.sql.exec("UPDATE link_sendings SET status = 'failed', reason = ?", reason);
    const page = await readHost(path);
    assert.match(page, words);
    assert.doesNotMatch(page, /theirs/);
  }
});

test("nothing is written to a paused system, and its messages stay readable", async () => {
  const website = createLinkingWebsite();
  const { submit, ada, readHost, server } = website;
  const linkId = await linkSystems(website);
  await receiveFromSam(website, linkId, { text: "Is Thursday free?" });
  pauseLink(server.context, linkId, "owner");
  const page = await readHost(`/systems/${linkId}/messages`);
  assert.match(page, /Is Thursday free/);
  assert.match(page, /You can't write now/);
  assert.doesNotMatch(page, /<textarea/);
  const refused = await submit(ada, "/do/write-to-system", { linkId, text: "Yes.", kind: "say" });
  assert.equal(refused.status, 400);
  assert.match(await refused.text(), /That connection is paused/);
  assert.equal(server.sql.exec("SELECT 1 FROM link_sendings").toArray().length, 0);
});

test("a switch that stops writing is named, with a way to it", async () => {
  const website = createLinkingWebsite();
  const { submit, ada, readHost, server } = website;
  const linkId = await linkSystems(website);
  const fields = { linkId, text: "Yes.", kind: "say" };
  const cases = /** @type {const} */ ([
    ["pause", undefined, /your off switch is on/i, "/conversations"],
    ["setServerPaused", { isPaused: true }, /the server is switched off/i, "/people"],
  ]);
  for (const [name, input, words, href] of cases) {
    /** @type {Function} */ (server.run)(server.ada, "page", name, input);
    const page = (await readHost(`/systems/${linkId}/messages`)).replace(/\s+/g, " ");
    assert.match(page, words);
    assert.match(page, new RegExp(`<a href="${href}">Turn it`));
    assert.doesNotMatch(page, /<textarea/);
    const refusal = await (await submit(ada, "/do/write-to-system", fields)).text();
    assert.match(refusal, words);
    assert.match(refusal, new RegExp(`href="${href}">Go to `));
  }
  assert.equal(server.sql.exec("SELECT 1 FROM link_sendings").toArray().length, 0);
});

test("a page of messages holds a limited number, with a way to the earlier ones", async () => {
  const website = createLinkingWebsite();
  const { readHost, server } = website;
  const linkId = await linkSystems(website);
  for (let number = 1; number <= LIMITS.messagesPerRead + 1; number += 1) {
    server.sql.exec(
      `INSERT INTO link_messages (link_id, direction, message_id, body, stored_at)
       VALUES (?, 'in', ?, 'unreadable', ?)`,
      linkId,
      `message-${number}`,
      server.context.now,
    );
  }
  const path = `/systems/${linkId}/messages`;
  const newest = await readHost(path);
  assert.ok(newest.includes(`${path}?back=1`));
  assert.equal(newest.split("This can&#39;t be read").length - 1, LIMITS.messagesPerRead);
  const earlier = await readHost(`${path}?back=1`);
  assert.equal(earlier.split("This can&#39;t be read").length - 1, 1);
  assert.doesNotMatch(earlier, /back=2/);
});

test("the host turns their Claude's answers on and off, and sees what stops it", async () => {
  const website = createLinkingWebsite();
  const { submit, ada, readHost, server } = website;
  const { sql, context } = server;
  const linkId = await linkSystems(website);
  const readPage = async () => (await readHost(`/systems/${linkId}/messages`)).replace(/\s+/g, " ");
  const off = await readPage();
  assert.match(off, /Anyone who writes through that system can then start it/);
  assert.match(off, /You have no Instructions/);
  assert.match(off, /action="\/do\/let-claude-answer"/);

  await submit(ada, "/do/let-claude-answer", { linkId });
  assert.match(await readPage(), /you have no background Claude/);
  finishSetup(server, server.ada);
  await submit(ada, "/do/save-instructions", { text: "Never name a price." });
  const on = await readPage();
  assert.match(on, /Your Claude answers Sam&#39;s system/);
  assert.match(on, /It follows <a href="\/instructions">your Instructions/);
  assert.doesNotMatch(on, /class="notice"|let-claude-answer/);

  sql.exec("UPDATE link_answering SET starts_alone = ?", LINK_LIMITS.startsAlone);
  assert.match(await readPage(), /It has stopped, because it started 20 times/);
  await submit(ada, "/do/let-claude-answer", { linkId });
  assert.doesNotMatch(await readPage(), /It has stopped/);

  saveLinkReport({ ...context, findKey: website.linkKeys.find }, linkId, {
    question: "Is <b>Thursday</b> fine?",
    note: "They asked for a day.",
    nextStep: "",
  });
  const asked = await readPage();
  assert.match(asked, /Your Claude asks.*Is &lt;b&gt;Thursday&lt;\/b&gt; fine\?/);
  assert.match(asked, /after reading the other side's messages/);
  assert.doesNotMatch(asked, /suggests you do/);

  await submit(ada, "/do/stop-answering", { linkId });
  assert.match(await readPage(), /action="\/do\/let-claude-answer"/);
  pauseLink(context, linkId, "owner");
  assert.doesNotMatch(await readPage(), /let-claude-answer/, "not while it's paused");
});
