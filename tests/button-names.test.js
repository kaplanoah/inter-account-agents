import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";

const PAGES = "worker/src/pages";
const PRONOUN = /\b(it|them)\b/i;

/**
 * Every way a page here names a button: a form's button, a link that looks like one, and the label
 * handed to a function that writes one.
 */
const LABELS = [
  /<button[^>]*>([^<]+)<\/button>/g,
  /<a\s+class="button[^>]*>([^<]+)<\/a/g,
  /writeAction\([^;]*?\},\s*(["`][^"`]+["`])/g,
  /writeNewTabLink\([^,()]+,\s*(["`][^"`]+["`])/g,
  /\blabel: (["`][^"`]+["`])/g,
  /\bconst [A-Z_]+ = (["`][^"`]+["`])/g,
];

/** @param {string} source */
const findLabels = (source) =>
  LABELS.flatMap((pattern) => [...source.matchAll(pattern)].map(([, label]) => label.trim()));

test("a button names the thing it acts on", () => {
  const files = [
    ...readdirSync(PAGES)
      .filter((name) => name.endsWith(".js"))
      .map((name) => `${PAGES}/${name}`),
    "worker/src/setup-steps.js",
  ];
  const labels = files.flatMap((file) => findLabels(readFileSync(file, "utf8")));
  for (const known of [
    "Find friend",
    "Show manual steps",
    '"End conversation"',
    '"Add to Claude"',
  ]) {
    assert.ok(labels.includes(known), `the search misses ${known}`);
  }
  assert.deepEqual(
    labels.filter((label) => PRONOUN.test(label)),
    [],
  );
});
