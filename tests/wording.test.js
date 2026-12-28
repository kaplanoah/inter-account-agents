import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/** What people and their Claudes read. Names in code, like `friend_id`, are left alone. */
const PLACES = ["worker/src", "docs", "README.md"];
const FRIEND = /\b(a|the|their|your|one|each|invite|find) friends?\b/i;
const MADE_UP_NAME = /\bSam('s)?\b/;

test("the other person is someone else, never a friend or a made-up name", () => {
  const files = execFileSync("git", ["ls-files", ...PLACES], { encoding: "utf8" })
    .split("\n")
    .filter((name) => /\.(js|md|txt)$/.test(name));
  assert.ok(files.includes("docs/join.md") && files.includes("worker/src/pages/pages.js"));
  const found = files.flatMap((file) =>
    readFileSync(file, "utf8")
      .replace(/\s+/g, " ")
      .split(/(?<=[.:;>]) /)
      .filter((sentence) => FRIEND.test(sentence) || MADE_UP_NAME.test(sentence))
      .map((sentence) => `${file}: ${sentence.slice(0, 200)}`),
  );
  assert.deepEqual(found, []);
});
