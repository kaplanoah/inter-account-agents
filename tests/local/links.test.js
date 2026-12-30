import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { LINK_LIMITS } from "../../worker/src/link/link-limits.js";
import { LINK_EXTENSION, makeLinkMessage } from "../../worker/src/link/link-messages.js";
import { openSigningKey } from "../../worker/src/link/signed-json.js";
import { COMPATIBILITY_DATE, buildTestWorker } from "./build-test-worker.js";

const LINK_ID = "link-of-ada-and-sam";
const ADDRESS = "https://links.example.com";

async function makeKey() {
  const { privateKey } = /** @type {CryptoKeyPair} */ (
    await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])
  );
  return openSigningKey(JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey)));
}

test("a linked system's messages go through the real store", async (context) => {
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: buildTestWorker("link-worker"),
      compatibilityDate: COMPATIBILITY_DATE,
      compatibilityFlags: ["nodejs_compat"],
      durableObjects: { STORE: { className: "LinkStore", useSQLite: true } },
      kvNamespaces: ["OAUTH_KV"],
      bindings: { HOST_GITHUB_ID: "1", HOST_NAME: "Ada", SERVER_SECRET: "x".repeat(32) },
    }),
  );
  context.after(() => worker.dispose());
  /** @param {string} method @param {any} [input] @returns {Promise<any>} */
  const ask = async (method, input) => {
    const body = JSON.stringify({ method, input });
    return (await worker.dispatchFetch(ADDRESS, { method: "POST", body })).json();
  };
  const samsKey = await makeKey();
  const contextId = await ask("linkSystem", {
    id: LINK_ID,
    ownKey: (await makeKey()).publicKey,
    confirmation: {
      termsVersion: 1,
      address: "https://sams-system.example/a2a",
      sender: "sams-system",
      receiver: "adas-server",
      publicKey: samsKey.publicKey,
      otherSignInId: "github:2",
    },
  });
  const write = (text = "Is Thursday free?", /** @type {string} */ messageId = randomUUID()) =>
    makeLinkMessage(
      {
        messageId,
        contextId,
        text,
        sentAt: Date.now(),
        details: {
          connection_id: LINK_ID,
          terms_version: 1,
          sequence: 1,
          from: { orchestration: "sams-system", author: { type: "agent", id: "assistant" } },
          to: "adas-server",
          kind: "ask",
        },
      },
      samsKey,
    );
  /** @param {any} message @returns {Promise<any>} */
  const send = async (message) => {
    const response = await worker.dispatchFetch(`${ADDRESS}/a2a`, {
      method: "POST",
      headers: { "A2A-Version": "1.0", "A2A-Extensions": LINK_EXTENSION },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "SendMessage", params: { message } }),
    });
    return response.json();
  };
  const readReason = async (/** @type {any} */ message) =>
    (await send(message)).error.data[0].reason;

  const message = await write();
  const [first, second] = await Promise.all([send(message), send(message)]);
  assert.ok(first.result, JSON.stringify(first));
  assert.deepEqual(second, first, "the same message twice at once is saved once");
  assert.equal(await readReason(await write("Another.", message.messageId)), "ID_REUSED");
  assert.equal(await readReason(await write("a\u200bb")), "TEXT_REFUSED");

  const { messages, marks, log } = await ask("readTables");
  assert.equal(messages.length, 1);
  assert.doesNotMatch(messages[0].body, /Thursday/);
  const namespace = await worker.getKVNamespace("OAUTH_KV");
  assert.equal(await namespace.get("link-mark"), marks.at(-1).mark);
  assert.equal(log.filter((/** @type {any} */ row) => row.action.startsWith("refused_")).length, 1);

  const rest = LINK_LIMITS.messagesPerHour - 1 + 5;
  const many = await Promise.all(Array.from({ length: rest }, async () => send(await write())));
  assert.equal(many.filter(({ result }) => result !== undefined).length, rest - 5);

  await ask("unlinkSystem", LINK_ID);
  assert.equal(await readReason(await write()), "NOT_ACCEPTED");
  assert.equal(await namespace.get(`link-key:${LINK_ID}`), null);
});
