import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { createTestServer } from "./test-server.js";

const DOCUMENTS = {
  privacy: readFileSync("docs/privacy.md", "utf8"),
  security: readFileSync("docs/security.md", "utf8"),
  privacyDetails: readFileSync("docs/privacy-details.md", "utf8"),
  securityDetails: readFileSync("docs/security-details.md", "utf8"),
};

test("every file the documents link to exists", () => {
  const links = [
    ...Object.values(DOCUMENTS)
      .join("\n")
      .matchAll(/\]\((?!https:)([^)#]+)/g),
  ];
  assert.ok(links.length > 0);
  for (const [, path] of links) assert.ok(existsSync(join("docs", path)), path);
});

test("the documents give the limits the code keeps", () => {
  const { privacy, privacyDetails, securityDetails } = DOCUMENTS;
  const days = (/** @type {number} */ milliseconds) => `${milliseconds / DAY_MS} days`;
  for (const [what, time] of [
    ["Who you are", `at most ${LIMITS.maxConversationLifeDays} days`],
    ["Conversations", `for ${LIMITS.defaultConversationLifeDays} days after it ends`],
    [
      "Conversations",
      `from ${LIMITS.minConversationLifeDays} to ${LIMITS.maxConversationLifeDays} days`,
    ],
    ["A log of who did what", days(LIMITS.logLifeMs)],
    ["Sign-ins", `${days(LIMITS.webSessionMs)} for the website`],
  ]) {
    const row = privacyDetails.split("\n").find((line) => line.startsWith(`- **${what}`));
    assert.ok(row?.includes(time), `${what}: ${row}`);
  }
  assert.ok(
    readFileSync("docs/join.md", "utf8").includes(
      `${LIMITS.defaultConversationLifeDays} days unless`,
    ),
  );
  assert.ok(privacy.includes(`${LIMITS.defaultConversationLifeDays} days after they end`));
  assert.ok(
    privacy.includes(
      `from ${LIMITS.minConversationLifeDays} to ${LIMITS.maxConversationLifeDays} days`,
    ),
  );
  assert.ok(securityDetails.includes(`at most ${LIMITS.wakeupsPerPersonPerDay} times a day`));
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
    "Say in docs/privacy-details.md what a new table holds, for how long and who sees it, then add it here.",
  );
});
