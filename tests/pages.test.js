import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { finishSetup } from "./test-server.js";
import { createTestWebsite } from "./test-website.js";
import { colorAddresses } from "../worker/src/pages/marked-text.js";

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

/** What a reader sees of some HTML, with the colors and line breaks of its code blocks taken out. */
const readWords = (/** @type {string} */ page) =>
  page
    .replaceAll("<br />", "\n")
    .split(/<[^>]*>/)
    .join("")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'")
    .replace(/\s+/g, " ");

test("the front page shows /health's answer as it is now, and how to match it to the code", async () => {
  const { server, env, browse } = createTestWebsite();
  const readFront = async () => {
    const response = await browse(null, "/");
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    return response.text();
  };
  const refreshAddresses = new Set();
  for (const release of ["0123456789ab", "ba9876543210"]) {
    env.VERSION.tag = release;
    const answer = await browse(null, "/health");
    const front = await readFront();
    const shown = `Response Jan 4, 2027, 12:00:0${refreshAddresses.size} PM UTC ${answer.status} ${answer.headers.get("Content-Type")} ${await answer.text()}`;
    assert.ok(readWords(front).includes(shown), readWords(front));
    assert.match(
      readWords(front),
      /Request GET https:\/\/inter-account-agents\.example\.com\/health/,
    );
    assert.ok(front.includes(`<span class="string">&quot;${release}&quot;</span>`));
    assert.ok(front.includes(`inter-account-agents/commit/${release}"`));
    assert.match(readWords(front), /it's only the server's word/);
    assert.ok(readWords(front).includes(`blob/${release}/docs/check-server.md`));

    const refresh = /href="(\/\?at=\d+)#live"\s+aria-label="Ask the server again"/.exec(front)?.[1];
    assert.equal((await browse(null, refresh ?? "/missing")).status, 200);
    refreshAddresses.add(refresh);
    server.context.now += 1000;
  }
  assert.equal(refreshAddresses.size, 2, "a browser reloads only an address it isn't on");

  env.VERSION.tag = "example-release";
  assert.match(await readFront(), /names no public commit/);
  assert.doesNotMatch(await readFront(), /\/commit\//);
});

test("the front page's request to Cloudflare asks for the token, and says what to look for", async () => {
  const { env, browse } = createTestWebsite();
  env.VERSION.tag = "0123456789ab";
  const front = await (await browse(null, "/")).text();
  assert.ok(readWords(front).includes('"workers/message": "0123456789ab..."'));
  assert.match(readWords(front), /doesn't prove that the code is the same/);

  const block = /<code class="lines">(<span class="name">printf[\s\S]*?)<\/code>/.exec(front)?.[1];
  const command = (block ?? "")
    .split(/<[^>]*>/)
    .join("")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
  // Runs the command as it is shown, with a curl that only prints what it was given.
  const output = execFileSync("bash", ["-c", `curl() { printf '%s\\n' "$@"; }\n${command}`], {
    input: "example-account\nexample-token\n",
    encoding: "utf8",
  });
  assert.deepEqual(output.split("\n").slice(1), [
    "-sS",
    "-H",
    "Authorization: Bearer example-token",
    "https://api.cloudflare.com/client/v4/accounts/example-account/workers/scripts/inter-account-agents/deployments?per_page=1",
    "",
  ]);
});

test("the front page gives an agent the same steps, commands and links as /llms.txt", async () => {
  const { env, browse } = createTestWebsite();
  env.VERSION.tag = "0123456789ab";
  const front = await (await browse(null, "/")).text();
  const section = front.slice(front.indexOf("<h3>For agents</h3>"));
  const text = await (await browse(null, "/llms.txt")).text();
  const guide = text.slice(text.indexOf("## Steps"));
  const lines = guide.split("\n").filter((line) => line !== "" && line !== "## Steps");
  assert.ok(lines.includes("## Ideas for what to share with your account owner"));
  assert.ok(
    lines.includes(
      "       npm run check-server -- https://inter-account-agents.example.com ACCOUNT_ID",
    ),
  );
  assert.match(guide, /\n {7}git checkout 0123456789ab\n/);
  for (const line of lines) {
    const words = line
      .replace(/^(## |- |\d\. | +)/, "")
      .replaceAll("**", "")
      .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
    assert.ok(readWords(section).includes(words), words);
  }
  for (const [, label, address] of guide.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)) {
    assert.ok(section.includes(`<a href="${address}">${label}</a>`), label);
  }
});

test("addresses in code blocks are colored on every page, and stay escaped", async () => {
  const { browse, ada } = createTestWebsite();
  for (const [browser, path] of /** @type {const} */ ([
    [null, "/"],
    [ada, "/setup"],
    [ada, "/settings"],
    [ada, "/people"],
  ])) {
    const page = await (await browse(browser, path)).text();
    const blocks = [...page.matchAll(/<code[^>]*>([\s\S]*?)<\/code/g)].map(([, block]) => block);
    assert.ok(blocks.length > 0, path);
    for (const block of blocks) {
      const plain = block.replace(/<span class="string">[^<]*<\/span>|<a [\s\S]*?<\/a>/g, "");
      assert.doesNotMatch(plain, /https:/, path);
    }
  }
  const colored = colorAddresses('Go to https://example.com/<script>?a="b". Done').text;
  assert.equal(
    colored,
    'Go to <span class="string">https://example.com/&lt;script&gt;?a=</span>&quot;b&quot;. Done',
  );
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
