import test from "node:test";
import assert from "node:assert/strict";
import { finishSetup } from "./test-server.js";
import { createTestWebsite } from "./test-website.js";

/** @param {Response} response */
const readTitles = async (response) =>
  [...(await response.text()).matchAll(/<h[12]>([^<]*)<\/h[12]>/g)].map(([, title]) => title);

test("the front page says what this is before anything else, and who can invite", async () => {
  const { browse } = createTestWebsite();
  const front = await browse(null, "/");
  assert.match(await front.clone().text(), /Share your GitHub username with Ada to be invited/);
  assert.deepEqual(await readTitles(front), [
    "Your Claude and a friend&#39;s Claude can talk to each other.",
    "Privacy and security",
    "Verify that the server is truly running the open source code",
  ]);
});

test("the front page shows /health's answer as it is now, and how to match it to the code", async () => {
  const { env, browse } = createTestWebsite();
  const readFront = async () => {
    const response = await browse(null, "/");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    return response.text();
  };
  for (const release of ["0123456789ab", "ba9876543210"]) {
    env.VERSION.tag = release;
    const answer = await (await browse(null, "/health")).text();
    const front = await readFront();
    const shown = front.replace(/<\/?span[^>]*>/g, "").replaceAll("&quot;", '"');
    assert.ok(shown.includes(`GET /health</a><br />${answer}</code>`), answer);
    assert.match(front, /<span\s+class="string"\s*>&quot;[\da-f]{12}&quot;<\/span/);
    assert.ok(front.includes(`inter-account-agents/commit/${release}"`));
    assert.match(front, /only the\s+server's own word/);
    assert.ok(front.includes(`blob/${release}/docs/check-server.md</code>`));
  }
  env.VERSION.tag = "example-release";
  assert.match(await readFront(), /names no public commit/);
  assert.doesNotMatch(await readFront(), /\/commit\//);
});

test("the front page gives an agent the same commands and links as /llms.txt", async () => {
  const { browse } = createTestWebsite();
  const front = await (await browse(null, "/")).text();
  const section = front.slice(front.indexOf("<h3>For agents</h3>"));
  const text = await (await browse(null, "/llms.txt")).text();
  const commands = [...text.matchAll(/^ {4}(.+)$/gm)].map(([, command]) => command);
  assert.equal(
    commands.at(-1),
    "npm run check-server -- https://inter-account-agents.example.com ACCOUNT_ID",
  );
  assert.ok(section.includes(commands.join("\n")));
  const links = [...text.matchAll(/^- \[([^\]]+)\]\(([^)]+)\)/gm)];
  assert.ok(links.length > 5);
  for (const [, label, address] of links) {
    assert.ok(section.includes(`<a href="${address}">${label}</a>`), label);
  }
});

test("setup is titled by its step, shows how far along it is, and leads back from Claude", async () => {
  const { server, browse, ada } = createTestWebsite();
  const page = await (await browse(ada, "/setup")).text();
  assert.match(page, /<h1>Connect your Claude<\/h1>/);
  assert.match(page, /Setup, step 2 of 5/);
  assert.equal(page.match(/<span class="reached">/g)?.length, 2);
  assert.match(page, /<a class="button quiet" href="\/setup">I've done it<\/a>/);
  assert.ok(page.indexOf("Add it to Claude</a>") < page.indexOf("If you get stuck"));

  finishSetup(server, ada.personId);
  const [title] = await readTitles(await browse(ada, "/setup"));
  assert.equal(title, "You&#39;re set up");
});

test("what waits for someone comes first, and off switches come last", async () => {
  const { server, browse, ada, join } = createTestWebsite();
  const sam = join("Sam", "github:2");
  finishSetup(server, ada.personId);
  const { id } = server.run(ada.personId, "chat", "proposeBrief", {
    friendId: sam.personId,
    topic: "Dinner",
    goal: "Agree on a time.",
  });
  const home = await browse(ada, "/");
  assert.match(await home.clone().text(), new RegExp(`<a class="button" href="/briefs/${id}">`));
  assert.deepEqual(await readTitles(home), [
    "Conversations",
    "Waiting for your approval",
    "All conversations",
    "Off switch",
  ]);
  assert.equal((await readTitles(await browse(ada, "/people"))).at(-1), "Off switch for everyone");
});

test("the menu marks the page someone is on, and shows People only to the host", async () => {
  const { browse, ada, join } = createTestWebsite();
  const page = await (await browse(ada, "/settings")).text();
  assert.match(page, /<a href="\/settings" aria-current="page">Settings<\/a>/);
  assert.equal(page.match(/aria-current="page"/g)?.length, 1);
  assert.match(page, /<a href="\/people" ?>People<\/a>/);
  const friendPage = await (await browse(join("Sam", "github:2"), "/settings")).text();
  assert.doesNotMatch(friendPage, /href="\/people"/);
});

test("the pages use a font this server gives to anyone, and load nothing from elsewhere", async () => {
  const { browse } = createTestWebsite();
  const front = await browse(null, "/");
  assert.match(front.headers.get("Content-Security-Policy") ?? "", /; font-src 'self';/);
  const page = await front.text();
  const addresses = [...page.matchAll(/url\("([^"]*)"\)/g)].map(([, address]) => address);
  assert.equal(addresses.length, 1);
  assert.match(addresses[0], /^\/[^/]/);

  const font = await browse(null, addresses[0]);
  assert.equal(font.status, 200);
  assert.equal(font.headers.get("Content-Type"), "font/woff2");
  assert.equal(font.headers.get("X-Content-Type-Options"), "nosniff");
  const bytes = Buffer.from(await font.arrayBuffer());
  assert.equal(bytes.subarray(0, 4).toString(), "wOF2");
});
