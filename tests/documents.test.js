import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { quoteDocument, readDocument, writeDocument } from "../worker/src/pages/documents.js";
import { createTestServer } from "./test-server.js";
import { DOCUMENTS } from "./test-website.js";

const VERSION = "0123456789ab";
const REPOSITORY = "https://github.com/kaplanoah/inter-account-agents";

/** @param {string} markdown */
const show = (markdown) =>
  writeDocument(readDocument(`# Title\n\n${markdown}`).blocks, VERSION).text;

test("the real documents can be shown, and every file they link to exists", () => {
  for (const markdown of Object.values(DOCUMENTS)) {
    assert.match(writeDocument(readDocument(markdown).blocks, VERSION).text, /<h2>/);
    const links = quoteDocument(markdown, VERSION).matchAll(/\/blob\/0123456789ab\/([^)#]+)/g);
    for (const [, path] of links) assert.ok(existsSync(path), path);
  }
});

test("each kind of block and text is shown as what it is", () => {
  assert.equal(show("## Part"), "<h2>Part</h2>");
  assert.equal(show("### Smaller"), "<h3>Smaller</h3>");
  assert.equal(
    show("**Bold** and `code_1`."),
    "<p><strong>Bold</strong> and <code>code_1</code>.</p>",
  );
  assert.match(show("- One\n- Two"), /<ul>\s*<li>One<\/li><li>Two<\/li>\s*<\/ul>/);
  assert.match(show("1. One\n2. Two"), /<ol>\s*<li>One<\/li><li>Two<\/li>\s*<\/ol>/);
  const table = show("| A | B |\n| --- | --- |\n| 1 | 2 |");
  assert.match(table, /<th scope="col">A<\/th><th scope="col">B<\/th>/);
  assert.match(table, /<td>1<\/td><td>2<\/td>/);
});

test("a link leads to this server's own page, or to the version of the file it runs", () => {
  assert.equal(show("[P](privacy.md)"), '<p><a href="/privacy">P</a></p>');
  assert.equal(
    show("[R](../README.md#check)"),
    `<p><a href="${REPOSITORY}/blob/${VERSION}/README.md#check">R</a></p>`,
  );
  assert.equal(show("[E](https://example.com/)"), '<p><a href="https://example.com/">E</a></p>');
});

test("text is never taken for HTML, and Markdown the pages can't show is refused", () => {
  assert.match(show("`<script>`"), /&lt;script&gt;/);
  for (const markdown of [
    "<b>Hi</b>",
    "*Slanted*",
    "_Slanted_",
    "[Run](javascript:alert)",
    "[Broken](a b)",
    "One line\nand another",
    "- One\n  - Inside",
    "```\ncode\n```",
  ]) {
    assert.throws(() => show(markdown), /can't show this Markdown/, markdown);
  }
  assert.throws(() => readDocument("No title"));
});

test("the privacy page gives the times the code keeps", () => {
  const { privacy } = DOCUMENTS;
  const countDays = (/** @type {number} */ milliseconds) => `${milliseconds / DAY_MS} days`;
  for (const [what, time] of [
    ["Messages", LIMITS.messageLifeMs],
    ["Briefs and reports", LIMITS.messageLifeMs],
    ["Suggested calendar events and reminders", LIMITS.messageLifeMs],
    ["Briefs you never approve", LIMITS.proposalLifeMs],
    ["Your name, GitHub username and account number", LIMITS.messageLifeMs],
    ["Log of actions", LIMITS.logLifeMs],
    ["Count of background task starts", LIMITS.deliveryRecordLifeMs],
    ["Website sign-ins", LIMITS.webSessionMs],
  ]) {
    const row = privacy.split("\n").find((line) => line.startsWith(`| ${what} |`));
    assert.ok(row?.includes(countDays(Number(time))), `${what}: ${row}`);
  }
});

test("nothing new is stored without the privacy page being checked", () => {
  const tables = createTestServer()
    .sql.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%'")
    .toArray()
    .map(({ name }) => name)
    .sort();
  assert.deepEqual(
    tables,
    [
      ...[
        "agreed_actions",
        "alert_settings",
        "alerts",
        "briefs",
        "connections",
        "conversations",
        "log",
        "messages",
      ],
      ...["participants", "people", "settings", "task_holds", "task_status", "turns", "usernames"],
      ...["wake_settings", "wakeup_counts", "wakeups", "web_sessions"],
    ],
    "Say in docs/privacy.md what a new table holds, for how long and who sees it, then add it here.",
  );
});
