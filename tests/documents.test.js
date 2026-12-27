import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { createTestServer } from "./test-server.js";

const DOCUMENTS = {
  privacy: readFileSync("docs/privacy.md", "utf8"),
  security: readFileSync("docs/security.md", "utf8"),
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

test("the documents give the limits the code keeps", () => {
  const { privacy, security } = DOCUMENTS;
  const days = (/** @type {number} */ milliseconds) => `${milliseconds / DAY_MS} days`;
  for (const [what, time] of [
    ["Who you are", `at most ${LIMITS.maxConversationLifeDays} days`],
    ["Conversations", `for ${LIMITS.defaultConversationLifeDays} days after it ends`],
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
  assert.ok(security.includes(`at most ${LIMITS.wakeupsPerPersonPerDay} times a day`));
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
        "log",
        "messages",
      ],
      ...["participants", "people", "settings", "task_holds", "task_status", "turns"],
      ...["unused_keys", "usernames"],
      ...["wake_settings", "wakeup_counts", "wakeups", "web_sessions"],
    ],
    "Say in docs/privacy.md what a new table holds, for how long and who sees it, then add it here.",
  );
});

test("everything an agent reads calls the person it works for its account owner", () => {
  const files = ["worker/src", "docs"].flatMap((folder) =>
    readdirSync(folder, { recursive: true, encoding: "utf8" }).map((name) => join(folder, name)),
  );
  for (const path of [...files, "README.md", "CONTRIBUTING.md"]) {
    if (!/\.(js|md)$/.test(path)) continue;
    assert.doesNotMatch(readFileSync(path, "utf8"), /your( own)? person\b/i, path);
  }
});
