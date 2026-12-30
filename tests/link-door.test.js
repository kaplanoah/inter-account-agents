import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { HOUR_MS, LIMITS } from "../worker/src/core/limits.js";
import { findNextDueTime, tidyUp } from "../worker/src/core/housekeeping.js";
import { LINK_EXTENSION, makeLinkMessage } from "../worker/src/link/link-messages.js";
import { readNewestMark } from "../worker/src/link/link-restores.js";
import { finishLinkChanges } from "../worker/src/link/link-upkeep.js";
import {
  addLink,
  confirmLink,
  deleteLink,
  findOpenLink,
  pauseLink,
} from "../worker/src/link/links.js";
import { openSigningKey } from "../worker/src/link/signed-json.js";
import { createTestWebsite } from "./test-website.js";

const LINK_ID = "link-of-ada-and-sam";
const HEADERS = { "A2A-Version": "1.0", "A2A-Extensions": LINK_EXTENSION };

async function makeKey() {
  const { privateKey } = /** @type {CryptoKeyPair} */ (
    await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])
  );
  return openSigningKey(JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey)));
}

const ownKey = await makeKey();
const samsKey = await makeKey();

/** The website with one link, and a way to send to its address as the linked system would. */
async function createLinkedWebsite() {
  const website = createTestWebsite();
  const { server, env, linkKeys } = website;
  const { context } = server;
  await linkKeys.create(LINK_ID);
  addLink(context, { id: LINK_ID, ownerId: server.ada, name: "Sam's system" });
  const confirmation = {
    termsVersion: 1,
    address: "https://sams-system.example/a2a",
    sender: "sams-system",
    receiver: "adas-server",
    publicKey: samsKey.publicKey,
    otherSignInId: "github:2",
  };
  confirmLink(context, LINK_ID, confirmation, ownKey.publicKey);
  const threadId = findOpenLink(context, LINK_ID)?.threadId ?? "";

  /** @param {{ text?: string, key?: typeof samsKey, details?: any }} [changes] */
  const write = ({ text = "Hi.", key = samsKey, details } = {}) =>
    makeLinkMessage(
      {
        messageId: randomUUID(),
        contextId: threadId,
        text,
        sentAt: context.now,
        details: {
          connection_id: LINK_ID,
          terms_version: 1,
          sequence: 1,
          from: { orchestration: "sams-system", author: { type: "agent", id: "assistant" } },
          to: "adas-server",
          kind: "say",
          ...details,
        },
      },
      key,
    );

  /** @param {any} message */
  const send = async (message) => {
    const body = { jsonrpc: "2.0", id: 1, method: "SendMessage", params: { message } };
    const response = await website.visit(null, "/a2a", {
      method: "POST",
      headers: HEADERS,
      body: JSON.stringify(body),
    });
    assert.equal(response.status, 200);
    return /** @type {any} */ (await response.json());
  };
  const count = (/** @type {string} */ table) =>
    server.sql.exec(`SELECT COUNT(*) AS count FROM ${table}`).toArray()[0].count;
  const finish = (/** @type {string | null} */ savedMark) =>
    finishLinkChanges(context, { namespace: env.OAUTH_KV, keys: linkKeys, savedMark });
  return { ...website, context, write, send, count, finish };
}

/** @param {any} answer */
const readReason = (answer) => answer.error.data[0].reason;

test("a linked system's message is saved, and answered with a receipt", async () => {
  const { write, send, count } = await createLinkedWebsite();
  const message = await write();
  const { id, result } = await send(message);
  assert.equal(id, 1);
  assert.equal(result.message.contextId, message.contextId);
  assert.equal(count("link_messages"), 1);
  assert.deepEqual((await send(message)).result, result, "a second try gets the same receipt");
  assert.equal(count("link_messages"), 1);
});

test("everyone who isn't linked gets the same answer, and changes nothing", async () => {
  const { write, send, count, env } = await createLinkedWebsite();
  const strangersKey = await makeKey();
  const before = count("link_log");
  // KV isn't even asked, so its trouble can't tell a real link from a made-up one either.
  env.OAUTH_KV.get = () => Promise.reject(new Error("KV is down."));
  const answers = [
    await send(await write({ key: strangersKey })),
    await send(await write({ key: strangersKey, details: { connection_id: randomUUID() } })),
  ];
  assert.deepEqual(answers[0], answers[1]);
  assert.equal(readReason(answers[0]), "NOT_ACCEPTED");
  assert.equal(count("link_log"), before);
});

test("a refusal says what to do, and when to try again", async () => {
  const { context, write, send } = await createLinkedWebsite();
  const refused = await send(await write({ text: "a\u200bb" }));
  assert.equal(readReason(refused), "TEXT_REFUSED");
  assert.match(refused.error.message, /send it as a new message/);
  assert.equal(refused.error.data.length, 1);
  pauseLink(context, LINK_ID, "owner");
  const paused = await send(await write());
  assert.equal(readReason(paused), "PAUSED");
  assert.equal(paused.error.data[1].retryDelay, "3600s");
});

test("only a short A2A request sent with POST is read", async () => {
  const { visit } = await createLinkedWebsite();
  assert.equal((await visit(null, "/a2a")).status, 405);
  const large = { method: "POST", headers: HEADERS, body: "x".repeat(64 * 1024 + 1) };
  assert.equal((await visit(null, "/a2a", large)).status, 413);
  const response = await visit(null, "/a2a", { method: "POST", headers: HEADERS, body: "{}" });
  assert.equal(readReason(await response.json()), "BAD_REQUEST");
});

test("while KV can't be read, a linked system is asked to try again", async (context) => {
  context.mock.method(console, "error", () => {});
  const { write, send, count, env } = await createLinkedWebsite();
  const read = env.OAUTH_KV.get;
  env.OAUTH_KV.get = () => Promise.reject(new Error("KV is down."));
  const message = await write();
  const answer = await send(message);
  assert.equal(readReason(answer), "UNAVAILABLE");
  assert.equal(answer.error.data[1].retryDelay, "60s");
  assert.equal(count("link_messages"), 0);
  env.OAUTH_KV.get = read;
  assert.ok((await send(message)).result);
});

test("a database that was put back accepts nothing until its owner resumes the link", async () => {
  const { write, send, env } = await createLinkedWebsite();
  await env.OAUTH_KV.put("link-mark", "a-change-the-database-forgot");
  assert.equal(readReason(await send(await write())), "NOT_ACCEPTED");
});

test("off switches and leaving are marked, so that a restore can't undo them unseen", async () => {
  const { server, context, finish, env } = await createLinkedWebsite();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  addLink(context, { id: "sams-link", ownerId: sam, name: "Eve's system" });
  /** @type {(() => void)[]} */
  const changes = [
    () => server.run(ada, "page", "pause"),
    () => server.run(ada, "page", "setServerPaused", { isPaused: true }),
    () => server.run(ada, "page", "removePerson", { personId: sam }),
  ];
  let saved = await finish(null);
  for (const change of changes) {
    change();
    const mark = readNewestMark(context);
    assert.notEqual(mark, saved);
    saved = await finish(saved);
    assert.equal((await env.OAUTH_KV.get(["link-mark"])).get("link-mark"), mark);
  }
  const [link] = server.sql.exec("SELECT * FROM links WHERE id = 'sams-link'").toArray();
  assert.equal(link.ended_at, context.now);
});

test("a pause made while KV saves an earlier mark is saved too, even if KV fails", async () => {
  const { server, context, finish, env } = await createLinkedWebsite();
  const { get, put } = env.OAUTH_KV;
  const readSaved = async () => (await get(["link-mark"])).get("link-mark") ?? null;
  const saved = await finish(null);
  server.run(server.ada, "page", "pause");
  env.OAUTH_KV.put = async (name, value) => {
    env.OAUTH_KV.put = put;
    await put(name, value);
    server.run(server.ada, "page", "setServerPaused", { isPaused: true });
  };
  assert.equal(await finish(saved), readNewestMark(context));
  assert.equal(await readSaved(), readNewestMark(context));

  server.run(server.ada, "page", "setServerPaused", { isPaused: false });
  const before = await finish(await readSaved());
  server.run(server.ada, "page", "setServerPaused", { isPaused: true });
  env.OAUTH_KV.put = () => Promise.reject(new Error("KV is down."));
  await assert.rejects(finish(before));
  env.OAUTH_KV.put = put;
  await finish(before);
  assert.equal(await readSaved(), readNewestMark(context));
});

test("a server without links keeps no marks", () => {
  const { server } = createTestWebsite();
  server.run(server.ada, "page", "pause");
  assert.equal(readNewestMark(server.context), null);
});

test("a deleted link's key goes from KV, and is tried again if that fails", async () => {
  const { context, finish, env, count } = await createLinkedWebsite();
  const names = async () => (await env.OAUTH_KV.get([`link-key:${LINK_ID}`])).values().next().value;
  assert.ok(await names());
  deleteLink(context, LINK_ID);
  assert.equal(findNextDueTime(context), 0);
  const remove = env.OAUTH_KV.delete;
  env.OAUTH_KV.delete = () => Promise.reject(new Error("KV is down."));
  await assert.rejects(finish(null));
  assert.equal(findNextDueTime(context), context.now + LIMITS.keyRetryMs);
  env.OAUTH_KV.delete = remove;
  context.now += LIMITS.keyRetryMs;
  await finish(null);
  assert.equal(await names(), null);
  assert.equal(count("link_unused_keys"), 0);
});

test("old messages of a link go with everything else that's old", async () => {
  const { context, write, send, count } = await createLinkedWebsite();
  await send(await write());
  context.now += 180 * 24 * HOUR_MS;
  tidyUp(context);
  assert.equal(count("link_messages"), 0);
});
