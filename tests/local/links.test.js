import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { writeReceipt } from "../../worker/src/link/a2a-requests.js";
import { LINK_LIMITS } from "../../worker/src/link/link-limits.js";
import {
  LINK_EXTENSION,
  makeLinkMessage,
  openLinkMessage,
} from "../../worker/src/link/link-messages.js";
import { openOwnKey } from "../../worker/src/link/own-system.js";
import { openSigningKey } from "../../worker/src/link/signed-json.js";
import { COMPATIBILITY_DATE, buildTestWorker } from "./build-test-worker.js";

const LINK_ID = "link-of-ada-and-sam";
const ADDRESS = "https://links.example.com";

async function makeKey() {
  const { privateKey } = /** @type {CryptoKeyPair} */ (
    await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])
  );
  const secret = JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey));
  return openSigningKey(secret);
}

/** @param {() => Promise<boolean>} isTrue */
async function waitUntil(isTrue) {
  for (let tries = 0; tries < 100; tries += 1) {
    if (await isTrue()) return;
    await setTimeout(50);
  }
  assert.fail("It never happened.");
}

test("a linked system's messages go through the real store", async (context) => {
  const samsKey = await makeKey();
  const ownKey = await openOwnKey("x".repeat(32));
  /** What Sam's system was sent. @type {any[]} */
  const arrived = [];
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: buildTestWorker("link-worker"),
      compatibilityDate: COMPATIBILITY_DATE,
      compatibilityFlags: ["nodejs_compat"],
      durableObjects: { STORE: { className: "LinkStore", useSQLite: true } },
      kvNamespaces: ["OAUTH_KV"],
      bindings: {
        HOST_GITHUB_ID: "1",
        HOST_NAME: "Ada",
        SERVER_SECRET: "x".repeat(32),
      },
      outboundService: async (request) => {
        const { id, params } = /** @type {any} */ (await request.json());
        arrived.push({ url: request.url, message: params.message });
        const { contextId: thread } = params.message;
        return Response.json(writeReceipt(id, { receiptId: randomUUID(), contextId: thread }));
      },
    }),
  );
  context.after(() => worker.dispose());
  /** @param {string} method @param {any} [input] @returns {Promise<any>} */
  const ask = async (method, input) => {
    const body = JSON.stringify({ method, input });
    return (await worker.dispatchFetch(ADDRESS, { method: "POST", body })).json();
  };
  const contextId = await ask("linkSystem", {
    id: LINK_ID,
    ownKey: ownKey.publicKey,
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

  const written = await ask("writeMessage", {
    linkId: LINK_ID,
    text: "Thursday works.",
    kind: "say",
    author: { type: "agent", id: "assistant" },
    via: "server",
    inReplyTo: message.messageId,
  });
  assert.equal(written.isAllowed, true, JSON.stringify(written));
  await waitUntil(async () => (await ask("readTables")).sendings[0]?.status === "sent");
  assert.equal(arrived.length, 1);
  assert.equal(arrived[0].url, "https://sams-system.example/a2a");
  const link = {
    connectionId: LINK_ID,
    sender: "adas-server",
    receiver: "sams-system",
    publicKey: ownKey.publicKey,
  };
  const opened = await openLinkMessage(arrived[0].message, { link, now: Date.now() });
  assert.equal(opened.isAccepted && opened.message.text, "Thursday works.");

  const rest = LINK_LIMITS.messagesPerHour - 1 + 5;
  const many = await Promise.all(Array.from({ length: rest }, async () => send(await write())));
  assert.equal(many.filter(({ result }) => result !== undefined).length, rest - 5);

  await ask("unlinkSystem", LINK_ID);
  assert.equal(await readReason(await write()), "NOT_ACCEPTED");
  assert.equal(await namespace.get(`link-key:${LINK_ID}`), null);
});
