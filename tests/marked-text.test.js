import test from "node:test";
import assert from "node:assert/strict";
import { writeMarkedText } from "../worker/src/pages/marked-text.js";

test("a link leads to a page here, or to an https address, and nowhere else", () => {
  for (const address of ["/setup", "/", "https://claude.ai/code"]) {
    assert.equal(writeMarkedText(`[Go](${address})`).text, `<a href="${address}">Go</a>`);
  }
  for (const address of [
    "javascript:alert",
    "http://evil.example",
    "//evil.example",
    "/\\evil.example",
    "data:text/html,hi",
    " https://evil.example",
    "setup",
  ]) {
    assert.throws(() => writeMarkedText(`[Go](${address})`), /https address/, address);
  }
});
