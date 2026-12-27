import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildWorker, describeBuild } from "../../scripts/build-worker.js";

test("the same code always builds the same bytes, and a deploy uploads exactly those", () => {
  const code = buildWorker();
  assert.ok(buildWorker().equals(code));
  const folder = mkdtempSync(join(tmpdir(), "inter-account-agents-"));
  try {
    const upload = join(folder, "upload");
    execFileSync(
      "npx",
      ["wrangler", "deploy", "--config", "worker/wrangler.toml", "--dry-run", "--outfile", upload],
      { stdio: "pipe" },
    );
    assert.ok(readFileSync(upload).includes(code));
  } finally {
    rmSync(folder, { recursive: true });
  }
  assert.doesNotMatch(
    code.toString("utf8"),
    new RegExp(process.cwd()),
    "no path from this machine",
  );
});

test("the check knows everything the Worker is connected to", () => {
  const { name, mainModule, bindings } = describeBuild();
  assert.equal(name, "inter-account-agents");
  assert.equal(mainModule, "index.js");
  assert.deepEqual(bindings.map((binding) => binding.name).sort(), [
    "GITHUB_CLIENT_ID",
    "GITHUB_CLIENT_SECRET",
    "HOST_GITHUB_ID",
    "HOST_NAME",
    "OAUTH_KV",
    "SERVER_SECRET",
    "STORE",
    "VERSION",
  ]);
});
