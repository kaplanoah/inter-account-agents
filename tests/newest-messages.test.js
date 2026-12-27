import assert from "node:assert/strict";
import test from "node:test";
import { keepNewestMessages } from "../worker/src/core/newest-messages.js";

const write = (/** @type {string[]} */ ...texts) => texts.map((text) => ({ text }));

test("the oldest messages are left out first, and the order stays", () => {
  const messages = write("a".repeat(500), "b", "c");
  assert.deepEqual(keepNewestMessages(messages, 600), write("b", "c"));
  assert.deepEqual(keepNewestMessages(messages, 2000), messages);
  assert.deepEqual(keepNewestMessages([], 600), []);
});

test("a line break or a quote counts as the two characters it takes", () => {
  const messages = write("\n".repeat(200), "b");
  assert.deepEqual(keepNewestMessages(messages, 800), write("b"));
});
