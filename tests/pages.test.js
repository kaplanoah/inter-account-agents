import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { LIMITS } from "../worker/src/core/limits.js";
import { finishSetup } from "./test-server.js";
import { createTestWebsite } from "./test-website.js";

/** @param {Response} response */
const readTitles = async (response) =>
  [...(await response.text()).matchAll(/<h[12]>([^<]*)<\/h[12]>/g)].map(([, title]) => title);

test("the front page says what this is before anything else, and who can invite", async () => {
  const { browse } = createTestWebsite();
  const front = await browse(null, "/");
  assert.match(await front.clone().text(), /To join, ask Ada for a link/);
  assert.deepEqual(await readTitles(front), [
    "Your Claude and a friend&#39;s Claude can talk to each other.",
    "Privacy and security",
    "Verify that the server is truly running the open source code",
  ]);
});

test("everyone can read the front page's explanation, wherever they are in joining", async () => {
  const { server, browse, submit, ada, inviteOnly } = createTestWebsite();
  const sam = inviteOnly("Sam", "github:2");
  const readSections = async (/** @type {typeof ada | null} */ browser, path = "/about") => {
    const page = await (await browse(browser, path)).text();
    return page.slice(page.indexOf("<section>")).replace(/class="refresh" href="[^"]*"/, "");
  };
  const front = await readSections(null, "/");
  for (const browser of [null, sam, ada]) assert.equal(await readSections(browser), front);
  for (const path of ["/", "/setup", "/settings"]) {
    for (const browser of [sam, ada]) {
      assert.match(await (await browse(browser, path)).text(), /<a href="\/about">/, path);
    }
  }
  assert.match(await (await browse(ada, "/about")).text(), /href="\/">Go to your conversations</);
  assert.match(await (await browse(sam, "/about")).text(), /href="\/">Go on with joining</);
  assert.equal(server.refuse(sam.personId, "page", "readOverview"), "not_a_member");

  for (const path of ["/", "/about"]) {
    assert.match(await (await browse(sam, path)).text(), /action="\/do\/sign-out"/, path);
  }
  const left = await submit(sam, "/do/sign-out", {});
  assert.equal(left.headers.get("Location"), "/");
  assert.match(await (await browse(sam, "/")).text(), />Sign in with GitHub</);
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
    const answer = await (await browse(null, "/health")).json();
    const front = await readFront();
    const shown = `Request GET /health Response ${JSON.stringify(answer, null, 2)} Answered at 12:00:0${refreshAddresses.size} PM UTC Ask again`;
    assert.ok(readWords(front).includes(shown.replace(/\s+/g, " ")), readWords(front));
    assert.ok(readWords(front).includes(`this server says it runs ${release}.`));
    assert.ok(front.includes('<a href="https://inter-account-agents.example.com/health">'));
    assert.ok(front.includes(`<span class="string">&quot;${release}&quot;</span>`));
    assert.ok(front.includes(`inter-account-agents/commit/${release}"`));
    assert.match(readWords(front), /it's only the server's word/);
    assert.ok(readWords(front).includes(`blob/${release}/docs/check-server.md`));

    const refresh = /class="refresh" href="(\/\?at=\d+)#live"/.exec(front)?.[1];
    assert.equal((await browse(null, refresh ?? "/missing")).status, 200);
    refreshAddresses.add(refresh);
    server.context.now += 1000;
  }
  assert.equal(refreshAddresses.size, 2, "a browser reloads only an address it isn't on");

  env.VERSION.tag = "example-release";
  assert.match(await readFront(), /names no public commit/);
  assert.doesNotMatch(await readFront(), /\/commit\//);
});

test("a line runs over a new answer, only after someone asks again and only if they allow motion", async () => {
  const { browse } = createTestWebsite();
  const page = await (await browse(null, "/")).text();
  assert.match(page, /<div class="exchange" id="live">/);
  assert.match(page, /class="refresh" href="[^"]*#live"/);
  const [style] = /<style>[\s\S]*<\/style>/.exec(page) ?? [""];
  const guarded = /@media \(prefers-reduced-motion: no-preference\) \{([\s\S]*?)\n {2}\}/.exec(
    style,
  );
  const rules = (guarded?.[1] ?? "").split("\n").filter((rule) => rule.trim() !== "");
  assert.equal(rules.length, 3);
  for (const rule of rules) assert.match(rule, /^ +\.exchange:target /);
  assert.doesNotMatch(style.replace(guarded?.[0] ?? "", ""), /animation|transition/);
});

test("the front page's request to Cloudflare asks for the token, and says what to look for", async () => {
  const { env, browse } = createTestWebsite();
  env.VERSION.tag = "0123456789ab";
  const front = await (await browse(null, "/")).text();
  assert.ok(readWords(front).includes('"workers/message": "0123456789ab..."'));
  assert.match(
    readWords(front),
    /shows which version was deployed\. Your Claude can compare the code itself, below/,
  );

  const block = /<code class="copy lines">(\(\s+<span class="command">printf[\s\S]*?)<\/code>/.exec(
    front,
  )?.[1];
  const command = (block ?? "")
    .split(/<[^>]*>/)
    .join("")
    .replaceAll("&quot;", '"')
    .replaceAll("&amp;", "&");
  // Runs the command as it is shown, with a curl that only prints what it was given.
  const script = `curl() { printf '%s\\n' "$@"; cat; }\n${command}\necho "left: $ACCOUNT_ID$TOKEN"`;
  const output = execFileSync("bash", ["-c", script], {
    input: "example-account\nexample-token\n",
    encoding: "utf8",
  });
  assert.deepEqual(output.split("\n").slice(1), [
    "-sS",
    "-H",
    "@-",
    "https://api.cloudflare.com/client/v4/accounts/example-account/workers/scripts/inter-account-agents/deployments?per_page=1",
    "Authorization: Bearer example-token",
    "left: ",
    "",
  ]);
});

test("the front page and /llms.txt give an agent the same instructions, word for word", async () => {
  const { env, browse } = createTestWebsite();
  env.VERSION.tag = "0123456789ab";
  const front = await (await browse(null, "/")).text();
  const section = front.slice(
    front.indexOf("<h3>For agents</h3>"),
    front.lastIndexOf("</section>"),
  );
  assert.match(section, /<a href="\/llms\.txt">Read these steps as plain text<\/a>/);
  const text = await (await browse(null, "/llms.txt")).text();
  const guide = text.slice(text.indexOf("## Steps") + "## Steps".length);
  assert.match(
    guide,
    /\n {7}git checkout 0123456789ab\n {7}npm ci\n {7}npm run check-server -- https:\/\/inter-account-agents\.example\.com ACCOUNT_ID\n/,
  );

  const removeSpaces = (/** @type {string} */ words) => words.replace(/\s+/g, "");
  const steps = section.slice(section.indexOf("<ol>"));
  const guideWords = guide
    .replace(/^(## |- |\d\. )/gm, "")
    .replaceAll("**", "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  assert.equal(removeSpaces(readWords(steps)), removeSpaces(guideWords));
  const [, aim] = /<\/p>\s*<p>([^<]+)<\/p>\s*<ol>/.exec(section) ?? [];
  assert.ok(aim && text.includes(aim), aim);
  assert.deepEqual(
    [...steps.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map(([, address, label]) => [
      label,
      address,
    ]),
    [...guide.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map(([, label, address]) => [label, address]),
  );
});

test("the front page and /llms.txt hide nothing from the person whose agent reads them", async () => {
  const { browse } = createTestWebsite();
  const front = await (await browse(null, "/")).text();
  const text = await (await browse(null, "/llms.txt")).text();
  for (const content of [front, text]) {
    // Plain ASCII leaves no room for invisible characters, written out or as codes.
    assert.match(content, /^[\n\x20-\x7e]*$/);
    assert.doesNotMatch(content.replaceAll("&#39;", "'"), /&#/);
    assert.doesNotMatch(content, /<!--/);
  }
  // The one thing hidden is how to copy on the other kind of device, in exactly these words.
  const hints = [...front.matchAll(/<span class="with-(mouse|touch)">([^<]*)<\/span>/g)];
  for (const [, device, words] of hints) {
    const hint = device === "mouse" ? "Click to select all, then copy." : "Press and hold to copy.";
    assert.equal(words, hint);
  }
  assert.equal(front.match(/class="[^"]*with-(mouse|touch)/g)?.length, hints.length);
  const hintStyle = [
    ".with-touch { display: none; }",
    "@media (pointer: coarse) { .with-mouse { display: none; } .with-touch { display: inline; } }",
  ];
  for (const rule of hintStyle) assert.ok(front.includes(rule), rule);
  assert.doesNotMatch(
    hintStyle.reduce((page, rule) => page.replace(rule, ""), front),
    /display:\s*none|visibility:|opacity:|font-size:\s*0[;\s}]|text-indent:|clip(-path)?:|position:|color:\s*transparent|<(template|noscript|script|details)\b|\shidden[\s>=]/i,
  );
  const unseenWords = [
    ...front.matchAll(/\s(?:aria-label|aria-description|title|alt|data-[\w-]+)="([^"]*)"/gi),
  ];
  assert.deepEqual(
    unseenWords.map(([, words]) => words),
    [],
  );
  for (const [, inside] of front.matchAll(/<svg[^>]*aria-hidden="true">([\s\S]*?)<\/svg>/g)) {
    assert.equal(readWords(inside).trim(), "");
  }
});

test("text to copy looks different from code to read, and says what to do with it", async () => {
  const { browse, ada } = createTestWebsite();
  for (const [browser, path] of /** @type {const} */ ([
    [null, "/"],
    [ada, "/setup"],
    [ada, "/settings"],
    [ada, "/people"],
  ])) {
    const page = await (await browse(browser, path)).text();
    const [style, body] = page.split("</style>");
    assert.match(
      style,
      /\.copy \{[^}]*border: 1px solid[^}]*background: var\(--tint\)[^}]*-webkit-user-select: all; user-select: all/,
    );
    const copies = [...body.matchAll(/<(div|code) class="copy[^>]*>/g)];
    assert.ok(copies.length > 0, path);
    assert.equal(body.match(/<p class="copy-label">[^<]+<\/p>/g)?.length, copies.length, path);
    assert.match(body, /Click to select all, then copy\.[^]*Press and hold to copy\./, path);
    for (const [, text] of body.matchAll(/<div class="copy">([^]*?)<\/div>/g)) {
      assert.equal(text, text.trim(), "nothing extra is copied");
      assert.doesNotMatch(text, /</, "it doesn't look like a link");
    }
  }
});

test("a link to Claude opens a new tab and says so, so the setup page stays open", async () => {
  const { server, browse, ada } = createTestWebsite();
  const readPages = async () =>
    (await (await browse(ada, "/setup")).text()) +
    (await (await browse(ada, "/setup?by=hand")).text());
  const readClaudeLinks = async () => {
    const page = await readPages();
    return [...page.matchAll(/<a [^>]*href="https:[^]*?<\/a\s*>/g)].map(([link]) => link);
  };
  const links = await readClaudeLinks();
  for (const door of /** @type {const} */ (["chat", "background"])) {
    server.run(server.ada, "page", "saveConnection", { door });
    links.push(...(await readClaudeLinks()));
  }
  assert.equal(links.length, 9);
  for (const link of links) {
    assert.match(
      link,
      /href="https:\/\/(claude\.ai|github\.com)\/[^"]*"\s+target="_blank"\s+rel="noopener"/,
    );
    assert.match(link, /aria-label="\(opens in a new tab\)"/);
  }
});

/** How bright a color such as #0a3069 looks, as WCAG 2 defines it. */
const readLuminance = (/** @type {string} */ color) => {
  const [red, green, blue] = [1, 3, 5].map((start) => {
    const share = parseInt(color.slice(start, start + 2), 16) / 255;
    return share <= 0.04045 ? share / 12.92 : ((share + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * red + 0.7152 * green + 0.0722 * blue;
};

test("every color in code has a style, and is easy to read in light and dark", async () => {
  const { browse } = createTestWebsite();
  const page = await (await browse(null, "/")).text();
  const kinds = new Set(
    [...page.matchAll(/<span class="(name|command|string|literal)">/g)].map(([, kind]) => kind),
  );
  assert.deepEqual([...kinds].sort(), ["command", "literal", "name", "string"]);
  const themes = [...page.matchAll(/:root \{[^}]*--background: (#[\da-f]{6});[^}]*\}/g)];
  assert.equal(themes.length, 2);
  for (const kind of kinds) {
    assert.ok(page.includes(`code .${kind} { color: var(--${kind}); }`), kind);
    for (const [theme, background] of themes) {
      const color = new RegExp(`--${kind}: (#[\\da-f]{6});`).exec(theme)?.[1] ?? "";
      const [dark, light] = [color, background].map(readLuminance).sort((a, b) => a - b);
      assert.ok((light + 0.05) / (dark + 0.05) >= 4.5, `${kind} ${color} on ${background}`);
    }
  }
});

test("setup is titled by its step, shows how far along it is, and leads back from Claude", async () => {
  const { server, browse, ada } = createTestWebsite();
  const page = await (await browse(ada, "/setup?by=hand")).text();
  assert.match(page, /<h1>Connect your Claude<\/h1>/);
  assert.match(page, /Setup, step 2 of 5/);
  assert.equal(page.match(/<span class="reached">/g)?.length, 2);
  assert.match(page, /<a class="button quiet" href="\/setup\?by=hand">I've done it<\/a>/);
  assert.ok(page.lastIndexOf("Add it to Claude") < page.indexOf("If you get stuck"));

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

test("the pages use fonts this server gives to anyone, and load nothing from elsewhere", async () => {
  const { browse } = createTestWebsite();
  const front = await browse(null, "/");
  assert.match(front.headers.get("Content-Security-Policy") ?? "", /; font-src 'self';/);
  const page = await front.text();
  const addresses = [...page.matchAll(/url\("([^"]*)"\)/g)].map(([, address]) => address);
  assert.deepEqual(addresses, ["/figtree.woff2", "/commit-mono.woff2"]);

  for (const address of addresses) {
    const font = await browse(null, address);
    assert.equal(font.status, 200);
    assert.equal(font.headers.get("Content-Type"), "font/woff2");
    assert.equal(font.headers.get("X-Content-Type-Options"), "nosniff");
    const bytes = Buffer.from(await font.arrayBuffer());
    assert.equal(bytes.subarray(0, 4).toString(), "wOF2");
  }
});

test("every page has the website's icon, which this server gives to anyone", async () => {
  const { browse, ada } = createTestWebsite();
  const types = {
    "/favicon.ico": "image/x-icon",
    "/icon.svg": "image/svg+xml",
    "/apple-touch-icon.png": "image/png",
  };
  for (const [person, path] of /** @type {const} */ ([
    [null, "/"],
    [ada, "/settings"],
  ])) {
    const page = await (await browse(person, path)).text();
    const icons = [...page.matchAll(/<link rel="(?:apple-touch-)?icon" href="([^"]*)"/g)];
    assert.deepEqual(
      icons.map(([, address]) => address),
      Object.keys(types),
    );
  }
  for (const [address, type] of Object.entries(types)) {
    const icon = await browse(null, address);
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get("Content-Type"), type);
    assert.equal(icon.headers.get("X-Content-Type-Options"), "nosniff");
    assert.match(icon.headers.get("Content-Security-Policy") ?? "", /^default-src 'none';/);
    assert.equal(icon.headers.get("Cross-Origin-Resource-Policy"), "cross-origin");
  }
});

test("the icon turns light in dark mode, and runs and loads nothing", async () => {
  const { browse } = createTestWebsite();
  const icon = await (await browse(null, "/icon.svg")).text();
  assert.match(icon, /@media \(prefers-color-scheme: dark\)/);
  const tags = [...icon.matchAll(/<([a-z]+)/gi)].map(([, tag]) => tag);
  assert.deepEqual(tags, ["svg", "style", "path"]);
  assert.doesNotMatch(icon, /\bon[a-z]+=|href|url\(|@import/i);
});

test("a person can read every message, however many a renewed conversation has", async () => {
  const { server, browse, ada, join } = createTestWebsite();
  const sam = join("Sam", "github:2");
  const conversationId = server.openConversation(ada.personId, sam.personId);
  for (let count = 1; count <= LIMITS.messagesPerRead + 1; count += 1) {
    if (count % LIMITS.defaultMessagesPerBrief === 0) {
      for (const { personId } of [ada, sam]) {
        const renewal = { conversationId, goal: "Go on." };
        const { id } = server.run(personId, "chat", "proposeBrief", renewal);
        server.run(personId, "page", "approveBrief", { briefId: id });
      }
    }
    server.run(ada.personId, "page", "sendMessage", { conversationId, text: `Message ${count}.` });
  }
  const path = `/conversations/${conversationId}`;
  const readPage = async (query = "") => (await browse(sam, path + query)).text();

  const newest = await readPage();
  assert.doesNotMatch(newest, /Message 1\./);
  assert.match(newest, /Message 2\./);
  assert.ok(newest.includes(`<a href="${path}?back=1">Show earlier messages</a>`));
  assert.doesNotMatch(newest, /Show the newest messages/);

  const older = await readPage("?back=1");
  assert.match(older, /Message 1\./);
  assert.doesNotMatch(older, /Message 2\.|Show earlier messages/);
  assert.ok(older.includes(`<a href="${path}">Show the newest messages</a>`));

  assert.match(await readPage("?back=9999"), /There are none this far back\./);
  for (const odd of ["-1", "1.5", "x", "99999"]) {
    assert.equal(await readPage(`?back=${odd}`), newest);
  }
});
