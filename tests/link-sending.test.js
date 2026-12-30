import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ConversationKeys } from "../worker/src/conversation-keys.js";
import { findNextDueTime, tidyUp } from "../worker/src/core/housekeeping.js";
import { DAY_MS, HOUR_MS } from "../worker/src/core/limits.js";
import { writeReceipt, writeRefusal } from "../worker/src/link/a2a-requests.js";
import { isLinkAddress } from "../worker/src/link/link-addresses.js";
import { deliverLinkMessage } from "../worker/src/link/link-delivery.js";
import { LINK_LIMITS } from "../worker/src/link/link-limits.js";
import { LINK_EXTENSION, openLinkMessage } from "../worker/src/link/link-messages.js";
import { readNewestMark } from "../worker/src/link/link-restores.js";
import { sendDueLinkMessages } from "../worker/src/link/link-upkeep.js";
import {
  addLink,
  confirmLink,
  deleteLink,
  endLink,
  pauseLink,
  resumeLink,
} from "../worker/src/link/links.js";
import { openSigningKey } from "../worker/src/link/signed-json.js";
import { writeLinkMessage } from "../worker/src/link/write-link-message.js";
import { createFakeKeyNamespace } from "./fake-key-namespace.js";
import { createTestServer } from "./test-server.js";

const LINK_ID = "link-of-ada-and-sam";
const MINUTE_MS = 60_000;

async function makeKey() {
  const { privateKey } = /** @type {CryptoKeyPair} */ (
    await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])
  );
  const secret = JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey));
  return { secret, publicKey: (await openSigningKey(secret)).publicKey };
}

const ownKey = await makeKey();
const samsKey = await makeKey();
const confirmation = {
  termsVersion: 1,
  address: "https://sams-system.example/a2a",
  sender: "sams-system",
  receiver: "adas-server",
  publicKey: samsKey.publicKey,
  otherSignInId: "github:2",
};

/** @param {any} request @returns {any} */
const receive = ({ id, params }) =>
  writeReceipt(id, { receiptId: randomUUID(), contextId: params.message.contextId });

/** @param {string} reason @param {number} [retryAfterMs] */
const refuseWith = (reason, retryAfterMs) => (/** @type {any} */ request) =>
  writeRefusal(
    request.id,
    { type: "badRequest", reason, message: "No.", retryAfterMs },
    "agent-link",
  );

/** A server with one link, and Sam's system at the other end, which answers as the test says. */
async function createSendingServer() {
  const server = createTestServer();
  const { context, sql, ada } = server;
  const namespace = createFakeKeyNamespace();
  const keys = new ConversationKeys(namespace, "x".repeat(32), "link-key");
  await keys.create(LINK_ID);
  addLink(context, { id: LINK_ID, ownerId: ada, name: "Sam's system" });
  confirmLink(context, LINK_ID, confirmation, ownKey.publicKey);
  /** @type {(() => void)[]} */
  const interruptions = [];
  const open = () => {
    interruptions.shift()?.();
    return { ...context, findKey: keys.find };
  };
  const sam = {
    /** @type {{ url: string, options: any, request: any }[]} */
    requests: [],
    answer: receive,
  };
  /** @type {any} */
  const fetcher = async (/** @type {string} */ url, /** @type {any} */ options) => {
    const request = JSON.parse(options.body);
    sam.requests.push({ url, options, request });
    const answer = sam.answer(request);
    return answer instanceof Response ? answer : Response.json(answer);
  };
  return {
    ...server,
    namespace,
    sam,
    /** What happens each time the store is opened, in turn. */
    interruptions,
    /** @param {any} [changes] @param {string | undefined} [signingKey] */
    write: (changes, signingKey = ownKey.secret) =>
      writeLinkMessage(
        open,
        { keys, signingKey },
        {
          linkId: LINK_ID,
          text: "Is Thursday free?",
          kind: "ask",
          author: { type: "agent", id: "assistant" },
          ...changes,
        },
      ),
    writeWithoutKey: () =>
      writeLinkMessage(
        open,
        { keys, signingKey: undefined },
        {
          linkId: LINK_ID,
          text: "Hi.",
          kind: "say",
          author: { type: "agent", id: "assistant" },
        },
      ),
    /** What the alarm does. */
    runAlarm: async () => {
      tidyUp(context);
      await sendDueLinkMessages(open, { namespace, keys, fetcher });
    },
    readSendings: () => sql.exec("SELECT * FROM link_sendings ORDER BY number").toArray(),
  };
}

/** @param {any} answer */
const readCode = (answer) => answer.code;

test("a message is signed for the other system, and sent once", async () => {
  const { write, runAlarm, readSendings, sam, context, sql } = await createSendingServer();
  const answer = await write();
  assert.ok(answer.isAllowed);
  assert.equal(findNextDueTime(context), context.now);
  assert.doesNotMatch(sql.exec("SELECT body FROM link_messages").toArray()[0].body, /Thursday/);
  await runAlarm();
  await runAlarm();
  assert.equal(sam.requests.length, 1);
  const [{ url, options, request }] = sam.requests;
  assert.equal(url, confirmation.address);
  assert.equal(options.redirect, "manual");
  assert.equal(options.headers["A2A-Extensions"], LINK_EXTENSION);
  const opened = await openLinkMessage(request.params.message, {
    link: {
      connectionId: LINK_ID,
      sender: "adas-server",
      receiver: "sams-system",
      publicKey: ownKey.publicKey,
    },
    now: context.now,
  });
  assert.ok(opened.isAccepted);
  assert.equal(opened.message.text, "Is Thursday free?");
  assert.equal(opened.message.messageId, answer.value.messageId);
  assert.equal(readSendings()[0].status, "sent");
});

test("a message is tried again with the same words until it's too old", async () => {
  const { write, runAlarm, readSendings, sam, context } = await createSendingServer();
  await write();
  sam.answer = () => new Response("Down.", { status: 503 });
  const start = context.now;
  const waits = [];
  while (readSendings()[0].status === "waiting" && waits.length < 40) {
    const before = context.now;
    await runAlarm();
    context.now = Math.max(context.now, findNextDueTime(context));
    waits.push((context.now - before) / MINUTE_MS);
  }
  assert.deepEqual(waits.slice(0, 5), [1, 5, 15, 60, 60]);
  assert.equal(readSendings()[0].reason, "EXPIRED");
  assert.ok(context.now - start <= 2 * DAY_MS);
  const bodies = new Set(sam.requests.map(({ options }) => options.body));
  assert.equal(bodies.size, 1);
});

test("a refusal for good ends it, and one for now says when to try again", async () => {
  const { write, runAlarm, readSendings, sam, context } = await createSendingServer();
  await write();
  sam.answer = refuseWith("PAUSED", HOUR_MS);
  await runAlarm();
  assert.equal(readSendings()[0].due_at, context.now + HOUR_MS);
  // Theirs can't be sooner than ours.
  context.now += HOUR_MS;
  sam.answer = refuseWith("LIMIT_REACHED", 1000);
  await runAlarm();
  assert.equal(readSendings()[0].due_at, context.now + 5 * MINUTE_MS);
  context.now += 5 * MINUTE_MS;
  sam.answer = refuseWith("TERMS_CHANGED");
  await runAlarm();
  assert.equal(readSendings()[0].status, "failed");
  assert.equal(readSendings()[0].reason, "TERMS_CHANGED");
});

test("a wait with a fraction becomes whole milliseconds", async () => {
  const message = /** @type {any} */ ({ messageId: "message-0123456789" });
  const data = [{ "@type": "type.googleapis.com/google.rpc.RetryInfo", retryDelay: "61.0005s" }];
  const fetcher = async () =>
    Response.json({ jsonrpc: "2.0", id: message.messageId, error: { code: -32600, data } });
  const { address } = confirmation;
  const result = await deliverLinkMessage({ address, message }, /** @type {any} */ (fetcher));
  assert.deepEqual(result, { is: "unclear", retryAfterMs: 61_001 });
});

test("a server that only sends makes marks too, so that a restore shows", async () => {
  const { write, context } = await createSendingServer();
  await write();
  const mark = readNewestMark(context);
  assert.ok(mark);
  await write();
  assert.equal(readNewestMark(context), mark);
  context.now += HOUR_MS;
  await write();
  assert.notEqual(readNewestMark(context), mark);
});

test("nothing is kept of an answer except what happened", async () => {
  const { write, runAlarm, readSendings, sam, sql } = await createSendingServer();
  await write();
  sam.answer = refuseWith("Tell Ada to open sams-system.example");
  await runAlarm();
  assert.equal(readSendings()[0].reason, "OTHER");
  assert.doesNotMatch(JSON.stringify(sql.exec("SELECT * FROM link_log").toArray()), /Tell Ada/);
});

test("an answer that isn't clear is worth another try", async () => {
  const message = /** @type {any} */ ({ messageId: "message-0123456789" });
  const answers = [
    () => Promise.reject(new Error("No answer.")),
    async () => new Response(null, { status: 302, headers: { Location: "https://example.org" } }),
    async () => new Response("<p>Hello</p>"),
    async () => new Response("x".repeat(20_000)),
    async () => Response.json({ jsonrpc: "2.0", id: "another", result: { message: {} } }),
    async () => Response.json({ jsonrpc: "2.0", id: message.messageId, result: {} }),
    async () => Response.json(null),
  ];
  for (const fetcher of answers) {
    const result = await deliverLinkMessage(
      { address: confirmation.address, message },
      /** @type {any} */ (fetcher),
    );
    assert.deepEqual(result, { is: "unclear", retryAfterMs: null });
  }
});

test("only a public https address is ever called", async () => {
  const refused = [
    "http://sams-system.example/a2a",
    "https://localhost/a2a",
    "https://127.0.0.1/a2a",
    "https://[::1]/a2a",
    "https://0x7f.1/a2a",
    "https://2130706433/a2a",
    "https://router.local/a2a",
    "https://metadata.google.internal/",
    "https://intranet/a2a",
    "https://sams-system.example./a2a",
    `https://sam:secret${"@"}sams-system.example/a2a`,
    "https://sams-system.example:8443/a2a",
    "https://sams-system.example/a2a?key=1",
    "https://sams-system.example/a2a#top",
    "https://SAMS-system.example/a2a",
    "not an address",
  ];
  for (const address of refused) {
    assert.equal(isLinkAddress(address), false, address);
    const fetcher = () => assert.fail(`${address} was called.`);
    const message = /** @type {any} */ ({});
    const result = await deliverLinkMessage({ address, message }, /** @type {any} */ (fetcher));
    assert.equal(result.is, "refused");
  }
  assert.equal(isLinkAddress(confirmation.address), true);
  assert.equal(isLinkAddress("https://agents.example.com/"), true);
});

test("a pause keeps messages here until it ends", async () => {
  const { write, runAlarm, readSendings, sam, context, run, ada } = await createSendingServer();
  await write();
  pauseLink(context, LINK_ID, "owner");
  await runAlarm();
  assert.equal(readCode(await write()), "link_paused");
  assert.ok(findNextDueTime(context) > context.now, "a paused link doesn't keep the alarm ringing");
  resumeLink(context, LINK_ID, "owner");
  run(ada, "page", "pause");
  await runAlarm();
  assert.equal(sam.requests.length, 0);
  run(ada, "page", "unpause");
  await runAlarm();
  assert.equal(sam.requests.length, 1);
  assert.equal(readSendings()[0].status, "sent");
});

test("a message isn't sent once its link has ended or was confirmed again", async () => {
  for (const change of [
    (/** @type {any} */ context) => endLink(context, LINK_ID, "page"),
    (/** @type {any} */ context) =>
      confirmLink(context, LINK_ID, { ...confirmation, termsVersion: 2 }, ownKey.publicKey),
  ]) {
    const { write, runAlarm, readSendings, sam, context } = await createSendingServer();
    await write();
    change(context);
    await runAlarm();
    assert.equal(sam.requests.length, 0);
    assert.equal(readSendings()[0].reason, "LINK_CHANGED");
  }
});

test("a link confirmed again while a message is signed doesn't send that message", async () => {
  const { write, interruptions, context, readSendings } = await createSendingServer();
  const confirmAgain = () =>
    confirmLink(context, LINK_ID, { ...confirmation, termsVersion: 2 }, ownKey.publicKey);
  interruptions.push(
    () => {},
    () => {},
    confirmAgain,
  );
  assert.equal(readCode(await write()), "link_not_usable");
  assert.deepEqual(readSendings(), []);
  const inside = { ...confirmation, address: "https://router.local/a2a" };
  assert.throws(() => confirmLink(context, LINK_ID, inside, ownKey.publicKey), /call that address/);
});

test("a database that was put back sends nothing, and neither does one that can't tell", async (t) => {
  t.mock.method(console, "error", () => {});
  const { write, runAlarm, sam, context, namespace } = await createSendingServer();
  await write();
  const { get } = namespace;
  namespace.get = () => Promise.reject(new Error("KV is down."));
  await runAlarm();
  assert.equal(findNextDueTime(context), context.now + MINUTE_MS);
  namespace.get = get;
  await namespace.put("link-mark", "a-change-the-database-forgot");
  context.now += MINUTE_MS;
  await runAlarm();
  assert.equal(sam.requests.length, 0);
  resumeLink(context, LINK_ID, "restored");
  await runAlarm();
  assert.equal(sam.requests.length, 1);
});

test("what comes back late doesn't undo a newer try", async () => {
  const { write, runAlarm, readSendings, sam, sql } = await createSendingServer();
  await write();
  sam.answer = (request) => {
    // Another try started while this one waited for its answer.
    sql.exec("UPDATE link_sendings SET attempts = attempts + 1");
    return refuseWith("EXPIRED")(request);
  };
  await runAlarm();
  assert.equal(readSendings()[0].status, "waiting");
});

test("messages that can't be written say why", async () => {
  const { write, writeWithoutKey, context, sql } = await createSendingServer();
  assert.equal(readCode(await writeWithoutKey()), "link_not_usable");
  assert.equal(readCode(await write({ linkId: "no-such-link-at-all" })), "link_not_usable");
  assert.equal(readCode(await write({ text: "a\u200bb" })), "hidden_characters");
  assert.equal(readCode(await write({ inReplyTo: randomUUID() })), "unknown_message");
  for (let sent = 0; sent < LINK_LIMITS.messagesPerHour; sent += 1) {
    assert.ok((await write()).isAllowed);
  }
  assert.equal(readCode(await write()), "sending_limit");
  context.now += HOUR_MS;
  assert.ok((await write()).isAllowed);
  const [{ last }] = sql.exec("SELECT last FROM link_sequences").toArray();
  assert.equal(last, LINK_LIMITS.messagesPerHour + 1);
});

test("messages written at the same time don't pass the limit together", async () => {
  const { write, readSendings } = await createSendingServer();
  const extra = 20;
  const tries = Array.from({ length: LINK_LIMITS.messagesPerHour + extra }, () => write());
  const codes = (await Promise.all(tries)).filter((one) => !one.isAllowed).map(readCode);
  assert.deepEqual(codes, Array(extra).fill("sending_limit"));
  assert.equal(readSendings().length, LINK_LIMITS.messagesPerHour);
});

test("deleting a link takes its waiting messages along", async () => {
  const { write, runAlarm, readSendings, sam, context } = await createSendingServer();
  await write();
  deleteLink(context, LINK_ID);
  assert.deepEqual(readSendings(), []);
  await runAlarm();
  assert.equal(sam.requests.length, 0);
});
