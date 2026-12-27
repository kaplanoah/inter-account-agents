import test from "node:test";
import assert from "node:assert/strict";
import { hideDetails, logProblem } from "../worker/src/problem-log.js";
import { createTestWebsite } from "./test-website.js";

const PRIVATE = "Dinner with Sam";

/** @param {import("node:test").TestContext} context */
function captureLog(context) {
  const { mock } = context.mock.method(console, "error", () => {});
  return () => mock.calls.map(({ arguments: words }) => words.join(" ")).join("\n");
}

test("an error is logged by its kind and place, never its words", (context) => {
  const readLog = captureLog(context);
  try {
    JSON.parse(PRIVATE);
  } catch (error) {
    assert.match(String(error), /Dinner/, "the error itself repeats the text");
    logProblem("Reading failed", error);
  }
  logProblem("Saving failed", new Error(`${PRIVATE}\n    at ${PRIVATE}`));
  logProblem("Sending failed", PRIVATE);
  assert.match(readLog(), /^Reading failed: SyntaxError\n[^]*? at .*problem-log\.test\.js/);
  assert.match(readLog(), /Sending failed: not an error/);
  assert.doesNotMatch(readLog(), /Dinner|Sam/);
});

test("what the store throws says nothing about what it was given", async (context) => {
  const readLog = captureLog(context);
  assert.equal(await hideDetails("Reading failed", async () => 1), 1);
  const fails = () => Promise.reject(new TypeError(PRIVATE));
  await assert.rejects(hideDetails("Reading failed", fails), (error) => {
    assert.doesNotMatch(String(error), /Dinner/);
    return true;
  });
  assert.match(readLog(), /^Reading failed: TypeError/);
  assert.doesNotMatch(readLog(), /Dinner/);
});

test("a page or an app that breaks says to try again, and logs no words", async (context) => {
  const readLog = captureLog(context);
  const { env, ada, browse } = createTestWebsite();
  env.STORE.getByName = () => {
    throw new Error(PRIVATE);
  };
  const page = await browse(ada, "/settings");
  assert.equal(page.status, 500);
  assert.match(await page.text(), /Try again in a minute/);
  Object.defineProperty(env, "VERSION", {
    get: () => {
      throw new Error(PRIVATE);
    },
  });
  const app = await browse(null, "/health");
  assert.equal(app.status, 500);
  assert.match(await app.text(), /Try again in a minute/);
  assert.doesNotMatch(readLog(), /Dinner/);
});
