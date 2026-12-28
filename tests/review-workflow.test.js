import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import assert from "node:assert/strict";

const workflow = readFileSync(".github/workflows/review.yml", "utf8");

/**
 * The script of one step, as GitHub hands it to Bash.
 * @param {string} name
 */
function readStepScript(name) {
  const [, step = ""] = workflow.split(`      - name: ${name}\n`);
  const [, script = ""] = /^ {8}run: \|\n((?: {10}.*\n|\n)+)/m.exec(step) ?? [];
  assert.notEqual(script, "", `no step called ${name} runs a script`);
  return script.replace(/^ {10}/gm, "");
}

/** @param {string} token */
function checkToken(token) {
  const { status, stdout, stderr } = spawnSync(
    "bash",
    ["-e", "-o", "pipefail", "-c", readStepScript("Check the token's shape")],
    { env: { PATH: process.env.PATH, CLAUDE_CODE_OAUTH_TOKEN: token }, encoding: "utf8" },
  );
  return { status, output: stdout + stderr };
}

test("the public log says nothing about a review token that looks right", () => {
  assert.deepEqual(checkToken("sk-ant-oat01-" + "x".repeat(30)), { status: 0, output: "" });
});

test("a review token pasted wrong is refused, without a word about its length", () => {
  for (const token of ["sk-ant-oat01-xx xx", "sk-ant-oat01-xx\nxx", "some-other-token"]) {
    const { status, output } = checkToken(token);
    assert.equal(status, 1);
    assert.match(output, /^::error::CLAUDE_CODE_OAUTH_TOKEN (has spaces|doesn't start)/);
    assert.ok(!output.includes(String(token.length)) && !output.includes(token));
  }
});
