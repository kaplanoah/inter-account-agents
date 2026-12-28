import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { test } from "node:test";

/** What people and their Claudes read. Names in code, like `friend_id`, are left alone. */
const PLACES = ["worker/src", "docs", "README.md"];
const FRIEND = /\b(a|the|their|your|one|each|invite|find) friends?\b/i;
const MADE_UP_NAME = /\bSam('s)?\b/;
/** What people say to their Claude names the person: "Work with [name]'s Claude". */
const REQUEST_WITHOUT_NAME = /\bWork with someone else's\b/;

test("the other person is someone else, never a friend or a made-up name", () => {
  const files = execFileSync("git", ["ls-files", ...PLACES], { encoding: "utf8" })
    .split("\n")
    .filter((name) => /\.(js|md|txt)$/.test(name));
  assert.ok(files.includes("docs/join.md") && files.includes("worker/src/pages/pages.js"));
  const found = files.flatMap((file) =>
    readFileSync(file, "utf8")
      .replace(/\s+/g, " ")
      .split(/(?<=[.:;>]) /)
      .filter((sentence) =>
        [FRIEND, MADE_UP_NAME, REQUEST_WITHOUT_NAME].some((wrong) => wrong.test(sentence)),
      )
      .map((sentence) => `${file}: ${sentence.slice(0, 200)}`),
  );
  assert.deepEqual(found, []);
});

test("people read about the server, never this server", () => {
  // A Claude may have other servers, so what the doors tell it says which one is meant.
  const files = execFileSync("git", ["ls-files", ...PLACES], { encoding: "utf8" })
    .split("\n")
    .filter((name) => /\.(js|md)$/.test(name) && !name.startsWith("worker/src/doors/"));
  const found = files.flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line) && /\bthis server\b(?! URL)/i.test(line))
      .map((line) => `${file}: ${line.trim().slice(0, 200)}`),
  );
  assert.deepEqual(found, []);
});

test("an ellipsis follows its word with no space", () => {
  const files = execFileSync("git", ["ls-files", ...PLACES], { encoding: "utf8" })
    .split("\n")
    .filter((name) => /\.(js|md|txt)$/.test(name));
  const found = files.flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      // Code spreads a value with the same three dots, right before a name or a bracket.
      .filter((line) => /[\w\]] \.\.\.(?![\w([{])/.test(line))
      .map((line) => `${file}: ${line.trim().slice(0, 200)}`),
  );
  assert.deepEqual(found, []);
});
