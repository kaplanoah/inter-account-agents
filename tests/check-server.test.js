import test from "node:test";
import assert from "node:assert/strict";
import { readLiveWorker } from "../scripts/cloudflare-api.js";
import { findServerDifferences } from "../scripts/compare-server.js";

/**
 * @typedef {import("../scripts/compare-server.js").Worker} Worker
 * @typedef {import("../scripts/compare-server.js").Version} Version
 */

const address = new URL("https://inter-account-agents.example.workers.dev");

/** @type {import("../scripts/compare-server.js").Build} */
const build = {
  name: "inter-account-agents",
  mainModule: "index.js",
  code: Buffer.from("export default {};"),
  bindings: [
    { name: "STORE", type: "durable_object_namespace", class_name: "ServerStore" },
    { name: "SERVER_SECRET", type: "secret_text" },
  ],
  compatibilityDate: "2026-12-01",
  compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
};

/** @type {Worker} */
const worker = {
  subdomain: { enabled: true, url: "https://inter-account-agents.example.workers.dev" },
  tail_consumers: [],
  references: {
    workers: [],
    domains: [],
    durable_objects: [{ worker_name: "inter-account-agents" }],
  },
};

/** @type {Version} */
const version = {
  main_module: "index.js",
  modules: [{ name: "index.js", content_base64: build.code.toString("base64") }],
  bindings: [
    { name: "SERVER_SECRET", type: "secret_text" },
    {
      name: "STORE",
      type: "durable_object_namespace",
      class_name: "ServerStore",
      script_name: "inter-account-agents",
    },
  ],
  compatibility_date: "2026-12-01",
  compatibility_flags: ["global_fetch_strictly_public", "nodejs_compat"],
};

/** @param {{ worker?: Partial<Worker>, versions?: Version[] }} [changes] */
const compare = (changes = {}) =>
  findServerDifferences({
    address,
    worker: { ...worker, ...changes.worker },
    versions: changes.versions ?? [version],
    build,
  });

test("a server that runs the public code has no differences", () => {
  assert.deepEqual(compare(), []);
});

test("another Worker's honest code doesn't pass for the one that answers", () => {
  for (const subdomain of [
    { enabled: true, url: "https://inter-account-agents.someone-else.example" },
    { enabled: false, url: "https://inter-account-agents.example.workers.dev" },
    undefined,
  ]) {
    assert.equal(compare({ worker: { subdomain } }).length, 1);
  }
});

test("any change to the live code or its settings is found", () => {
  const code = Buffer.from("export default {} ;").toString("base64");
  /** @type {Partial<Version>[]} */
  const changes = [
    { modules: [{ name: "index.js", content_base64: code }] },
    { modules: [...(version.modules ?? []), { name: "extra.js", content_base64: "" }] },
    { modules: undefined },
    { main_module: "other.js" },
    { compatibility_date: "2020-01-01" },
    { compatibility_flags: [] },
    { assets: {} },
    { containers: [{}] },
    { bindings: version.bindings?.slice(1) },
    { bindings: [...(version.bindings ?? []), { name: "COPY", type: "kv_namespace" }] },
  ];
  for (const change of changes) {
    assert.equal(
      compare({ versions: [{ ...version, ...change }] }).length,
      1,
      JSON.stringify(change),
    );
  }
});

test("storage borrowed from another Worker is found", () => {
  const bindings = version.bindings?.map((binding) => ({
    ...binding,
    ...(binding.script_name && { script_name: "other" }),
  }));
  assert.match(compare({ versions: [{ ...version, bindings }] }).join(), /from other/);
});

test("a second live version that differs is found", () => {
  assert.equal(compare({ versions: [version, { ...version, modules: [] }] }).length, 1);
  assert.equal(compare({ versions: [] }).length, 1);
});

test("another Worker that listens in or reaches the storage is found", () => {
  assert.equal(compare({ worker: { tail_consumers: [{ name: "listener" }] } }).length, 1);
  assert.equal(
    compare({ worker: { references: { durable_objects: [{ worker_name: "other" }] } } }).length,
    1,
  );
});

test("the check reads every version that is live now, and nothing older", async () => {
  /** @type {string[]} */
  const asked = [];
  const fetcher = /** @type {typeof fetch} */ (
    async (url, options) => {
      const path = String(url).replace("https://api.cloudflare.com/client/v4/accounts/1", "");
      asked.push(path);
      assert.equal(new Headers(options?.headers).get("Authorization"), "Bearer token");
      const deployments = [
        {
          annotations: { "workers/message": "newest" },
          versions: [{ version_id: "a" }, { version_id: "b" }],
        },
        { versions: [{ version_id: "old" }] },
      ];
      return Response.json({
        success: true,
        result: path.endsWith("/deployments") ? { deployments } : {},
      });
    }
  );
  const live = await readLiveWorker(
    { accountId: "1", name: "inter-account-agents" },
    { token: "token", fetcher },
  );
  assert.equal(live.versions.length, 2);
  assert.equal(live.message, "newest");
  assert.deepEqual(asked, [
    "/workers/workers/inter-account-agents",
    "/workers/scripts/inter-account-agents/deployments",
    "/workers/workers/inter-account-agents/versions/a?include=modules",
    "/workers/workers/inter-account-agents/versions/b?include=modules",
  ]);
});

test("a refusal from Cloudflare stops the check, with its reason and what to do", async () => {
  const fetcher = async () =>
    Response.json({ success: false, errors: [{ message: "No access" }] }, { status: 403 });
  await assert.rejects(
    readLiveWorker({ accountId: "1", name: "inter-account-agents" }, { token: "token", fetcher }),
    /403.*No access.*a new one from the host/,
  );
});
