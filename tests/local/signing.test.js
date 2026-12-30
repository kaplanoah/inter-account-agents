import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { isSignedJson } from "../../worker/src/link/signed-json.js";

const COMPATIBILITY_DATE = "2026-12-01";

function buildSigningWorker() {
  const folder = mkdtempSync(join(tmpdir(), "inter-account-agents-"));
  const flags = ["--compatibility-date", COMPATIBILITY_DATE, "--compatibility-flags=nodejs_compat"];
  try {
    execFileSync(
      "npx",
      ["wrangler", "deploy", "tests/local/signing-worker.js", "--name", "signing", ...flags].concat(
        "--dry-run",
        "--outdir",
        folder,
      ),
      { stdio: "pipe" },
    );
    return readFileSync(join(folder, "signing-worker.js"), "utf8");
  } finally {
    rmSync(folder, { recursive: true });
  }
}

test("Cloudflare's runtime and Node accept each other's signatures", async (context) => {
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: buildSigningWorker(),
      compatibilityDate: COMPATIBILITY_DATE,
      compatibilityFlags: ["nodejs_compat"],
    }),
  );
  context.after(() => worker.dispose());
  const { privateKey } = /** @type {CryptoKeyPair} */ (
    await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])
  );
  const secret = JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey));
  const document = { text: "Which nights are free?", number: 3 };
  const other = { ...document, number: 4 };
  const answer = await worker.dispatchFetch("https://signing.example.com/", {
    method: "POST",
    body: JSON.stringify({ secret, document, other }),
  });
  const { publicKey, signature, ...results } = /** @type {any} */ (await answer.json());
  assert.deepEqual(results, { isSigned: true, isOtherSigned: false, isMismatchRefused: true });
  assert.equal(await isSignedJson(document, signature, { kind: "message", publicKey }), true);
});
