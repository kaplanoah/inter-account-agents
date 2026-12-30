import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const COMPATIBILITY_DATE = "2026-12-01";

/**
 * Bundles a Worker that only a test uses.
 * @param {string} name Its file here, without `.js`.
 */
export function buildTestWorker(name) {
  const folder = mkdtempSync(join(tmpdir(), "inter-account-agents-"));
  const flags = ["--compatibility-date", COMPATIBILITY_DATE, "--compatibility-flags=nodejs_compat"];
  try {
    execFileSync(
      "npx",
      ["wrangler", "deploy", `tests/local/${name}.js`, "--name", name, ...flags].concat(
        "--dry-run",
        "--outdir",
        folder,
      ),
      { stdio: "pipe" },
    );
    return readFileSync(join(folder, `${name}.js`), "utf8");
  } finally {
    rmSync(folder, { recursive: true });
  }
}
