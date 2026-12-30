import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { createTestServer } from "./test-server.js";

const DOCUMENTS = {
  privacy: readFileSync("docs/privacy.md", "utf8"),
  security: readFileSync("docs/security.md", "utf8"),
  howItWorks: readFileSync("docs/how-it-works.md", "utf8"),
};

test("every file the documents link to exists", () => {
  for (const [folder, text] of [
    ...Object.values(DOCUMENTS).map((document) => ["docs", document]),
    [".", readFileSync("README.md", "utf8")],
  ]) {
    const links = [...text.matchAll(/\]\((?!https:)([^)#]+)/g)];
    assert.ok(links.length > 0);
    for (const [, path] of links) assert.ok(existsSync(join(folder, path)), path);
  }
});

/** The anchors GitHub gives a document's headings. @param {string} text */
const listAnchors = (text) =>
  [...text.matchAll(/^#+ (.*)$/gm)].map(([, heading]) =>
    heading
      .toLowerCase()
      .replace(/[^\p{L}\p{N} _-]/gu, "")
      .replaceAll(" ", "-"),
  );

test("every heading the documents link to exists", () => {
  const paths = ["README.md", ...readdirSync("docs").map((name) => join("docs", name))];
  let count = 0;
  for (const path of paths.filter((name) => name.endsWith(".md"))) {
    const text = readFileSync(path, "utf8");
    for (const [, file, anchor] of text.matchAll(/\]\((?!https:)([^)#]*\.md)?#([^)]+)\)/g)) {
      const target = file === undefined ? text : readFileSync(join(dirname(path), file), "utf8");
      assert.ok(listAnchors(target).includes(anchor), `${path}: ${file ?? ""}#${anchor}`);
      count++;
    }
  }
  assert.ok(count > 0);
});

test("the documents give the limits the code keeps", () => {
  const { privacy, security, howItWorks } = DOCUMENTS;
  const days = (/** @type {number} */ milliseconds) => `${milliseconds / DAY_MS} days`;
  for (const [what, time] of [
    ["Who you are", `at most ${LIMITS.maxConversationLifeDays} days`],
    ["Conversations", `for ${LIMITS.defaultConversationLifeDays} days after it's written`],
    ["A log of who did what", days(LIMITS.logLifeMs)],
    ["Sign-ins", `${days(LIMITS.webSessionMs)} for the website`],
  ]) {
    const row = privacy.split("\n").find((line) => line.startsWith(`- **${what}`));
    assert.ok(row?.includes(time), `${what}: ${row}`);
  }
  assert.ok(
    privacy.includes(
      `change the ${LIMITS.defaultConversationLifeDays} days to anything from ${LIMITS.minConversationLifeDays} to ${LIMITS.maxConversationLifeDays}`,
    ),
  );
  const joining = readFileSync("docs/join.md", "utf8");
  assert.ok(joining.includes(`${LIMITS.defaultConversationLifeDays} days unless`));
  assert.ok(
    joining.includes(
      `at most ${LIMITS.wakeupsPerPersonPerHour} an hour and at most ${LIMITS.wakeupsPerPersonPerDay} a day`,
    ),
  );
  const starts = [...security.matchAll(/(\d+) starts/g)].map(([, count]) => Number(count));
  assert.deepEqual([...new Set(starts)], [LIMITS.wakeupsPerPersonPerDay]);
  for (const document of [security, howItWorks]) {
    assert.ok(
      document.includes(
        `at most ${LIMITS.wakeupsPerPersonPerHour} times an hour and at most ${LIMITS.wakeupsPerPersonPerDay} times a day`,
      ),
    );
  }
  for (const document of [security, howItWorks]) {
    assert.ok(
      document.includes(
        `at most ${LIMITS.messagesPerPersonPerHour} messages an hour and ${LIMITS.messagesPerPersonPerDay} a day`,
      ),
    );
  }
  assert.ok(
    howItWorks.includes(`answered within ${days(LIMITS.invitationLifeMs)} of being drafted`),
  );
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
        "briefs",
        "connections",
        "conversation_lives",
        "conversations",
        "guard_checks",
        "guard_failures",
        "instruction_unused_keys",
        "instructions",
        "invitation_notices",
        "join_links",
        "join_requests",
        "link_answering",
        "link_confirmations",
        "link_log",
        "link_marks",
        "link_message_ids",
        "link_messages",
        "link_offers",
        "link_own_keys",
        "link_pauses",
        "link_reports",
        "link_sendings",
        "link_sequences",
        "link_turns",
        "link_unused_keys",
        "links",
        "log",
        "messages",
      ],
      ...[
        "participants",
        "people",
        "questions",
        "reports",
        "settings",
        "task_holds",
        "task_status",
        "turns",
      ],
      ...["unused_keys", "usernames", "waits"],
      ...["wake_settings", "wakeup_counts", "wakeups", "web_sessions"],
    ],
    "Say in docs/privacy.md what a new table holds, for how long and who sees it, then add it here.",
  );
});

const TEXTS = [
  ...["worker/src", "docs"].flatMap((folder) =>
    readdirSync(folder, { recursive: true, encoding: "utf8" }).map((name) => join(folder, name)),
  ),
  "README.md",
  "CONTRIBUTING.md",
].filter((path) => /\.(js|md)$/.test(path));

test("everything an agent reads calls the person it works for its account owner", () => {
  for (const path of TEXTS) {
    assert.doesNotMatch(readFileSync(path, "utf8"), /your( own)? person\b/i, path);
  }
});

test("what the host's account can read is said in one way, and never in bold", () => {
  for (const path of TEXTS) {
    const text = readFileSync(path, "utf8");
    // docs/privacy.md opens in its own words, which the owner chose.
    if (path !== join("docs", "privacy.md")) {
      assert.doesNotMatch(text, /can (technically read every message|read every)/, path);
    }
    for (const [bold] of text.matchAll(/\*\*[^*\n]+\*\*|<strong>.*?<\/strong>/gs)) {
      assert.doesNotMatch(bold, /can (technically )?read|describeHostAccess/, path);
    }
    if (path !== join("worker/src", "host-access.js")) {
      assert.doesNotMatch(text, /runs the server and \$/, `${path} should use describeHostAccess`);
    }
  }
});
