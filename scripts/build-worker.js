import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { unstable_readConfig as readConfig } from "wrangler";

const CONFIG = "worker/wrangler.toml";

/**
 * Builds the Worker as a deploy would, without deploying. The same commit always gives the same
 * bytes, and they are exactly what a deploy uploads.
 */
export function buildWorker() {
  const folder = mkdtempSync(join(tmpdir(), "inter-account-agents-"));
  try {
    execFileSync(
      "npx",
      ["wrangler", "deploy", "--config", CONFIG, "--dry-run", "--outdir", folder],
      { stdio: "pipe" },
    );
    return readFileSync(join(folder, "index.js"));
  } finally {
    rmSync(folder, { recursive: true });
  }
}

/**
 * Builds the Worker and says how Cloudflare should describe it.
 * @returns {import("./compare-server.js").Build}
 */
export function describeBuild() {
  const config = readConfig({ config: CONFIG }, { hideWarnings: true });
  return {
    name: config.name ?? "",
    mainModule: basename(config.main ?? ""),
    code: buildWorker(),
    bindings: [
      ...config.durable_objects.bindings.map(({ name, class_name }) => ({
        name,
        type: "durable_object_namespace",
        class_name,
      })),
      ...config.kv_namespaces.map(({ binding }) => ({ name: binding, type: "kv_namespace" })),
      ...(config.version_metadata
        ? [{ name: config.version_metadata.binding, type: "version_metadata" }]
        : []),
      ...(config.secrets?.required ?? []).map((name) => ({ name, type: "secret_text" })),
    ],
    compatibilityDate: config.compatibility_date ?? "",
    compatibilityFlags: config.compatibility_flags,
  };
}
