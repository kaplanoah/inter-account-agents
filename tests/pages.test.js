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
  assert.match(await front.clone().text(), /Either way, Ada adds you first/);
  assert.deepEqual(await readTitles(front), [
    "Your Claude and someone else&#39;s Claude can talk to each other.",
    "How do you want to connect?",
    "Privacy and security",
    "Verify that the server is truly running the open source code",
  ]);
});

test("the front page explains the server to everyone, and gives each their own next step", async () => {
  const { server, browse, ada, join, inviteOnly } = createTestWebsite();
  const eve = inviteOnly("Eve", "github:3");
  const sam = join("Sam", "github:2");
  finishSetup(server, sam.personId);
  const read = async (/** @type {typeof ada | null} */ browser) => {
    const page = await (await browse(browser, "/")).text();
    const explanation = page.slice(page.indexOf("<section>"));
    const [, next] = /<a class="button" href="([^"]*)"/.exec(page) ?? [];
    return { explanation, next };
  };
  const { explanation } = await read(null);
  for (const [browser, next] of /** @type {const} */ ([
    [null, "/use-claude"],
    [eve, "/setup"],
    [ada, "/setup"],
    [sam, "/conversations"],
  ])) {
    assert.deepEqual(await read(browser), { explanation, next });
  }
});

test("a stranger picks one of two ways to connect, and can still switch", async () => {
  const { browse, ada, inviteOnly } = createTestWebsite();
  const read = async (/** @type {string} */ path) => (await browse(null, path)).text();
  const front = await read("/");
  const choice = front.slice(front.indexOf('class="choice"'), front.indexOf("<section>"));
  const ways = [...choice.matchAll(/href="([^"]*)"/g)].map(([, path]) => path);
  assert.deepEqual(ways, ["/use-claude", "/link-system"]);
  const [claude, system] = await Promise.all(ways.map(read));
  assert.match(claude, /<h1>Use your Claude<[^]*href="\/sign-in\?returnTo=\/setup"/);
  assert.match(claude, /href="\/link-system"/);
  assert.match(system, /<h1>Link your system<[^]*href="\/use-claude"/);
  assert.match(system, /ready to link to https:\/\/inter-account-agents\.example\.com\./);
  // Whoever has started with Claude goes on where they were.
  for (const browser of [ada, inviteOnly("Eve", "github:3")]) {
    assert.equal((await browse(browser, "/use-claude")).headers.get("Location"), "/setup");
    assert.equal((await browse(browser, "/link-system")).status, 200);
  }
});

/** The menu's links and buttons, in order, and which of them is the page someone is on. */
const readMenu = (/** @type {string} */ page) => {
  const menus = [...page.matchAll(/<nav>([^]*?)<\/nav>/g)];
  assert.equal(menus.length, 1);
  const [[, menu]] = menus;
  const words = [...menu.matchAll(/<(?:a|button)[^>]*>([^<]*)</g)].map(([, word]) => word);
  return { words, current: /aria-current="page">([^<]*)</.exec(menu)?.[1] };
};

test("every page has one menu, with only what someone can open, and marks where they are", async () => {
  const { server, browse, submit, ada, join, inviteOnly } = createTestWebsite();
  const [sam, eve] = [join("Sam", "github:2"), inviteOnly("Eve", "github:3")];
  const conversationId = server.openConversation(ada.personId, sam.personId);
  const friendMenu = ["Home", "Set up", "Conversations", "Settings", "Sign out"];
  const hostMenu = ["Home", "Set up", "Conversations", "Settings", "People", "Sign out"];
  for (const [browser, path, words, current] of /** @type {const} */ ([
    [null, "/", ["Home", "Set up", "Sign in"], "Home"],
    [null, "/join?link=old", ["Home", "Set up", "Sign in"], undefined],
    [null, "/sign-in/callback?error=access_denied", ["Home", "Set up", "Sign in"], undefined],
    [eve, "/", ["Home", "Set up", "Sign out"], "Home"],
    [eve, "/setup", ["Home", "Set up", "Sign out"], "Set up"],
    [sam, "/", friendMenu, "Home"],
    [sam, "/setup", friendMenu, "Set up"],
    [sam, "/conversations", friendMenu, "Conversations"],
    [sam, `/conversations/${conversationId}`, friendMenu, undefined],
    [sam, "/settings", friendMenu, "Settings"],
    [sam, "/people", friendMenu, undefined],
    [sam, "/missing", friendMenu, undefined],
    [ada, "/people", hostMenu, "People"],
    [ada, "/briefs/unknown", hostMenu, undefined],
  ])) {
    assert.deepEqual(
      readMenu(await (await browse(browser, path)).text()),
      { words, current },
      path,
    );
  }
  const refused = await submit(ada, "/do/unknown", {});
  assert.deepEqual(readMenu(await refused.text()).words, hostMenu);
  const left = await submit(eve, "/do/sign-out", {});
  assert.equal(left.headers.get("Location"), "/");
  assert.equal((await browse(eve, "/setup")).headers.get("Location"), "/sign-in?returnTo=%2Fsetup");
});

test("someone goes straight on to setup after they accept, or to what they were connecting", async () => {
  const { browse, inviteOnly } = createTestWebsite();
  const sam = inviteOnly("Sam", "github:2");
  for (const [path, returnTo] of [
    ["/conversations", "/setup"],
    ["/settings", "/setup"],
    ["/authorize?state=1", "/authorize?state=1"],
  ]) {
    const page = await (await browse(sam, path)).text();
    assert.match(page, /Before you join, Sam/);
    assert.ok(page.includes(`name="returnTo" value="${returnTo}"`), path);
  }
});

test("the form for a Fire URL checks it as the server does, so a mistake keeps the token", async () => {
  const { server, browse, ada } = createTestWebsite();
  for (const door of /** @type {const} */ (["chat", "background"])) {
    server.run(server.ada, "page", "saveConnection", { door });
  }
  const page = await (await browse(ada, "/setup?task=ready")).text();
  const pattern = /name="fireUrl"[^>]*pattern="([^"]*)"/.exec(page)?.[1] ?? "";
  // The flag browsers read it with, which refuses some patterns that work without it.
  const check = new RegExp(`^(?:${pattern})$`, "v");
  assert.match("https://api.anthropic.com/v1/claude_code/routines/trig_1-a/fire", check);
  for (const address of [
    "https://claude.ai/code/routines/trig_1",
    "https://api.anthropic.com/v1/claude_code/routines/../fire",
  ]) {
    assert.doesNotMatch(address, check);
  }
});

test("an invitation has a message that opens Claude, and the one who sent it hears whether to say so", async () => {
  const { server, browse, ada, join } = createTestWebsite();
  const sam = join("Sam", "github:2");
  const draft = { friendId: sam.personId, topic: "Dinner", goal: "Agree on a time." };
  const { id: briefId, conversationId } = server.run(ada.personId, "chat", "proposeBrief", draft);
  server.run(ada.personId, "page", "approveBrief", { briefId });
  const read = async (/** @type {typeof ada} */ browser) =>
    (await browse(browser, `/conversations/${conversationId}`)).text();
  const link = /href="(https:\/\/claude\.ai\/code\/new[^"]*)"/.exec(await read(sam))?.[1] ?? "";
  const message = new URL(link).searchParams.get("q") ?? "";
  assert.ok(message.includes(conversationId));
  assert.doesNotMatch(message, /Dinner/, "no words from the friend go in the link");
  assert.match(
    await read(ada),
    /Let the other person know, because their Claude can&#39;t notify them yet/,
  );
  finishSetup(server, sam.personId);
  const page = await read(ada);
  assert.match(page, /The server has the other person&#39;s Claude notify them/);
  assert.doesNotMatch(page, /Let the other person know/);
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
    assert.ok(readWords(front).includes(`the server says it runs ${release}.`));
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
    front.indexOf('<h3 id="for-agents">For agents</h3>'),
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
  // The one script adds a copy button to each text to copy, and changes no words.
  assert.doesNotMatch(
    front.replace('<script src="/copy-button.js" defer></script>', ""),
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

test("someone can have their Claude look into the server before they say they understand", async () => {
  const { browse, inviteOnly } = createTestWebsite();
  const sam = inviteOnly("Sam", "github:2");
  const page = await (await browse(sam, "/setup")).text();
  const [link, path, id] =
    /<a href="(\/)#([\w-]+)">ask your Claude to do an independent security evaluation<\/a>/.exec(
      page,
    ) ?? [];
  assert.ok(
    link && page.indexOf(link) < page.indexOf(">I understand<"),
    "it comes before the button",
  );
  assert.ok(
    (await (await browse(sam, path)).text()).includes(`<h3 id="${id}">For agents</h3>`),
    "the link leads there before they have joined",
  );
});

test("text to copy looks different from code to read, and has a label", async () => {
  const { server, browse, ada } = createTestWebsite();
  server.run(server.ada, "page", "invitePerson", {
    name: "Sam",
    signInId: "github:2",
    username: "sam",
  });
  for (const [browser, path] of /** @type {const} */ ([
    [null, "/"],
    [ada, "/setup?help=on"],
    [ada, "/settings"],
    [ada, "/people"],
  ])) {
    const page = await (await browse(browser, path)).text();
    const [style, body] = page.split("</style>");
    assert.match(style, /\.copy \{[^}]*border: 1px solid[^}]*background: var\(--tint\)/);
    const copies = [...body.matchAll(/<(div|code) class="copy[^>]*>/g)];
    assert.ok(copies.length > 0, path);
    assert.equal(body.match(/<p class="copy-label">[^<]+<\/p>/g)?.length, copies.length, path);
    for (const [, text] of body.matchAll(/<div class="copy">([^]*?)<\/div>/g)) {
      assert.equal(text, text.trim(), "nothing extra is copied");
      assert.doesNotMatch(text, /</, "it doesn't look like a link");
    }
  }
});

test("a link to Claude opens a new tab and says so, so the setup page stays open", async () => {
  const { server, browse, ada } = createTestWebsite();
  const readPages = async () =>
    (await (await browse(ada, "/setup?add=first")).text()) +
    (await (await browse(ada, "/setup?help=on")).text()) +
    (await (await browse(ada, "/setup?by=hand")).text()) +
    (await (await browse(ada, "/setup?task=trig_1")).text());
  const readClaudeLinks = async () => {
    const page = await readPages();
    return [...page.matchAll(/<a [^>]*href="https:[^]*?<\/a\s*>/g)].map(([link]) => link);
  };
  const links = await readClaudeLinks();
  for (const door of /** @type {const} */ (["chat", "background"])) {
    server.run(server.ada, "page", "saveConnection", { door });
    links.push(...(await readClaudeLinks()));
  }
  assert.equal(links.length, 17);
  for (const link of links) {
    assert.match(
      link,
      /href="https:\/\/(claude\.ai|github\.com)\/[^"]*"\s+target="_blank"\s+rel="noopener"/,
    );
    assert.match(link, /aria-label="\(opens in a new tab\)"/);
  }
});

test("icons are sized by the text beside them, and a link's underline ends with its text", async () => {
  const { browse, ada } = createTestWebsite();
  const setup = await (await browse(ada, "/setup")).text();
  const front = await (await browse(null, "/")).text();
  const icons = [setup, front].flatMap((page) => page.match(/<svg\s+class="icon"[^>]*>/g) ?? []);
  assert.equal(icons.length, 2);
  for (const icon of icons) assert.doesNotMatch(icon, / (width|height)=/);
  assert.match(setup, /\.icon \{[^}]*width: [\d.]+em; height: [\d.]+em;/);
  assert.match(setup, />More details on how it works<svg/);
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
  const page = await (await browse(ada, "/setup?add=first")).text();
  assert.match(page, /<h1>Connect your Claude<\/h1>/);
  assert.match(page, /Setup, step 2 of 5/);
  assert.equal(page.match(/<span class="reached">/g)?.length, 2);
  assert.ok(page.lastIndexOf("Add to Claude") < page.indexOf("Stuck?"));

  finishSetup(server, ada.personId);
  const [title] = await readTitles(await browse(ada, "/setup"));
  assert.equal(title, "You&#39;re set up");
});

test("a button to the setup page says Set up at first, and Continue setup after that", async () => {
  const { server, browse, ada, inviteOnly } = createTestWebsite();
  const readLabels = async (/** @type {typeof ada} */ browser, /** @type {string[]} */ paths) => {
    const labels = [];
    for (const path of paths) {
      const page = await (await browse(browser, path)).text();
      const buttons = page.matchAll(/class="button[^"]*" href="\/setup"\s*>([^<]*)</g);
      labels.push(...[...buttons].map(([, label]) => label));
    }
    return labels;
  };
  const paths = ["/", "/conversations", "/settings"];
  assert.deepEqual(await readLabels(inviteOnly("Sam", "github:2"), ["/"]), ["Set up"]);
  assert.deepEqual(await readLabels(ada, paths), ["Set up", "Set up", "Set up"]);
  server.run(ada.personId, "page", "saveConnection", { door: "chat" });
  const later = await readLabels(ada, paths);
  assert.deepEqual(later, ["Continue setup", "Continue setup", "Continue setup"]);
  finishSetup(server, ada.personId);
  assert.deepEqual(await readLabels(ada, paths), ["See setup"]);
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
  const home = await browse(ada, "/conversations");
  assert.match(await home.clone().text(), new RegExp(`<a class="button" href="/briefs/${id}">`));
  assert.deepEqual(await readTitles(home), [
    "Conversations",
    "Waiting for your approval",
    "All conversations",
    "Off switch",
  ]);
  assert.equal((await readTitles(await browse(ada, "/people"))).at(-1), "Off switch for everyone");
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

test("a person can read every message, however many a conversation has", async () => {
  const { server, browse, ada, join } = createTestWebsite();
  const sam = join("Sam", "github:2");
  const conversationId = server.openConversation(ada.personId, sam.personId);
  for (let count = 1; count <= LIMITS.messagesPerRead + 1; count += 1) {
    server.run(ada.personId, "page", "sendMessage", { conversationId, text: `Message ${count}.` });
    server.passTime(60_000);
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
