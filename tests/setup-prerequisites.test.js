import test from "node:test";
import assert from "node:assert/strict";
import { findMissingPrerequisite } from "../scripts/setup-prerequisites.js";
import { readWranglerAnswer } from "../scripts/wrangler-answer.js";

const READY = {
  nodeVersion: "v22.21.0",
  neededNode: ">=22.21",
  hasPackages: true,
  isTerminal: true,
  folder: "/home/ada/inter-account-agents",
};

test("setup starts on a computer that has everything", () => {
  assert.equal(findMissingPrerequisite(READY), null);
  assert.equal(findMissingPrerequisite({ ...READY, nodeVersion: "v24.0.0" }), null);
});

test("setup names an old Node.js, and how to update it", () => {
  for (const nodeVersion of ["v22.18.0", "v22.3.0", "v9.99.0"]) {
    const missing = findMissingPrerequisite({ ...READY, nodeVersion }) ?? "";
    assert.match(missing, /needs Node\.js 22\.21 or newer/);
    assert.ok(missing.includes(`runs ${nodeVersion.slice(1)}.`));
    assert.match(missing, /https:\/\/nodejs\.org/);
    assert.match(missing, /cd "\/home\/ada\/inter-account-agents" && npm ci/);
  }
});

test("setup says when packages or a terminal are missing", () => {
  assert.match(findMissingPrerequisite({ ...READY, hasPackages: false }) ?? "", /npm ci/);
  assert.match(findMissingPrerequisite({ ...READY, isTerminal: false }) ?? "", /terminal window/);
});

test("Wrangler's own words explain why it failed", () => {
  const tooOld = { status: 1, stdout: "", stderr: "Wrangler requires at least Node.js v22.19.0." };
  assert.throws(() => readWranglerAnswer(["whoami", "--json"], tooOld), /at least Node\.js v22/);
  const missing = { status: null, stdout: null, stderr: null, error: new Error("npx ENOENT") };
  assert.throws(() => readWranglerAnswer(["deploy"], missing), /npx ENOENT/);
  const empty = { status: 0, stdout: "", stderr: "Something odd." };
  assert.throws(() => readWranglerAnswer(["auth", "token", "--json"], empty), /Something odd/);
  assert.equal(readWranglerAnswer(["deploy"], empty), "");
});

test("a token Wrangler printed never ends up in an error", () => {
  const noisy = { status: 0, stdout: 'Notice\n{"token":"example-token"}', stderr: "" };
  assert.throws(
    () => readWranglerAnswer(["auth", "token", "--json"], noisy),
    ({ message }) => !message.includes("example-token"),
  );
});

test("being signed out of Cloudflare is an answer, not a failure", () => {
  const stdout = '{"loggedIn":false}';
  assert.equal(readWranglerAnswer(["whoami", "--json"], { status: 1, stdout, stderr: "" }), stdout);
  assert.throws(() => readWranglerAnswer(["deploy"], { status: 1, stdout, stderr: "" }));
});
