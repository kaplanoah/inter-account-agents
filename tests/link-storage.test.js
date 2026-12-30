import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { DAY_MS, HOUR_MS } from "../worker/src/core/limits.js";
import { setPaused, setServerPaused } from "../worker/src/core/off-switch.js";
import { LINK_LIMITS } from "../worker/src/link/link-limits.js";
import { readLinkMessage } from "../worker/src/link/link-content.js";
import {
  MAX_CLOCK_LEAD_MS,
  MESSAGE_LIFE_MS,
  makeLinkMessage,
  openLinkMessage,
} from "../worker/src/link/link-messages.js";
import {
  pauseAfterRestore,
  markNewMessage,
  readNewestMark,
  restrictLinks,
  saveMarkOutside,
  widenLinks,
} from "../worker/src/link/link-restores.js";
import { deleteOldLinkData } from "../worker/src/link/link-retention.js";
import {
  addLink,
  confirmLink,
  deleteLink,
  endLink,
  findOpenLink,
  pauseLink,
  resumeLink,
} from "../worker/src/link/links.js";
import { storeReceivedMessage } from "../worker/src/link/receive-link-message.js";
import { openSigningKey } from "../worker/src/link/signed-json.js";
import { createFakeKeyNamespace } from "./fake-key-namespace.js";
import { createTestServer } from "./test-server.js";

const LINK_ID = "link-of-ada-and-sam";
const SAM = /** @type {const} */ ({ type: "person", github_id: 2, name: "Sam" });

async function makeKey() {
  const { privateKey } = /** @type {CryptoKeyPair} */ (
    await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])
  );
  return openSigningKey(JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey)));
}

const ownKey = await makeKey();
const samsKey = await makeKey();
const newKey = await makeKey();

const confirmation = {
  termsVersion: 1,
  address: "https://sams-system.example/a2a",
  sender: "sams-system",
  receiver: "adas-server",
  publicKey: samsKey.publicKey,
  otherSignInId: "github:2",
};

/** A server with one link that works, and ways to send it messages. */
function createLinkedServer() {
  const server = createTestServer();
  const { context, keys, sql, ada } = server;
  keys.set(LINK_ID, randomBytes(32));
  addLink(context, { id: LINK_ID, ownerId: ada, name: "Sam's system" });
  confirmLink(context, LINK_ID, confirmation, ownKey.publicKey);
  const threadId = findOpenLink(context, LINK_ID)?.threadId ?? "";

  /** @param {{ id?: string, text?: string, thread?: string, sentAt?: number, key?: typeof samsKey, details?: any }} [changes] */
  const write = ({ id = randomUUID(), text = "Hi.", thread = threadId, ...changes } = {}) =>
    makeLinkMessage(
      {
        messageId: id,
        contextId: thread,
        text,
        sentAt: changes.sentAt ?? context.now,
        details: {
          connection_id: LINK_ID,
          terms_version: 1,
          sequence: 1,
          from: { orchestration: "sams-system", author: SAM },
          to: "adas-server",
          kind: "say",
          ...changes.details,
        },
      },
      changes.key ?? samsKey,
    );

  /**
   * Checks the signature and stores the message, with something in between if asked.
   * @param {any} received
   * @param {() => void} [between]
   * @returns {Promise<any>}
   */
  const receive = async (received, between = () => {}) => {
    const open = findOpenLink(context, LINK_ID);
    const opened = await openLinkMessage(received, { link: open?.link ?? null, now: context.now });
    if (!opened.isAccepted || open === null) return opened;
    between();
    return context.transact(() => storeReceivedMessage(context, open, { ...opened, received }));
  };
  const send = async (/** @type {any} */ changes) => receive(await write(changes));
  const count = (/** @type {string} */ table) =>
    sql.exec(`SELECT COUNT(*) AS count FROM ${table}`).toArray()[0].count;
  return { ...server, threadId, write, receive, send, count };
}

test("a message is stored as it was signed, and only encrypted", async () => {
  const { context, sql, write, receive } = createLinkedServer();
  const message = await write({ text: "Is Thursday free?" });
  const answer = await receive(message);
  assert.equal(answer.isNew, true);
  const [{ body }] = sql.exec("SELECT body FROM link_messages").toArray();
  assert.doesNotMatch(body, /Thursday|Sam/);
  const place = /** @type {const} */ ({
    linkId: LINK_ID,
    direction: "in",
    messageId: message.messageId,
  });
  assert.deepEqual(JSON.parse(readLinkMessage(context, place, body) ?? ""), message);
  for (const other of [{ direction: "out" }, { linkId: "another" }, { messageId: "another" }]) {
    const moved = /** @type {any} */ ({ ...place, ...other });
    const read = readLinkMessage(
      { ...context, findKey: () => context.findKey(LINK_ID) },
      moved,
      body,
    );
    assert.equal(read, null);
  }
});

test("a second try gets the same receipt and does nothing twice", async () => {
  const { context, write, receive, count } = createLinkedServer();
  const message = await write();
  const first = await receive(message);
  pauseLink(context, LINK_ID, "owner");
  const second = await receive(message);
  assert.deepEqual(second, { ...first, isNew: false });
  assert.equal(count("link_messages"), 1);
});

test("an id can't be used again for another message, however old it is", async () => {
  const { context, passTime, send, count } = createLinkedServer();
  const id = randomUUID();
  await send({ id, text: "One." });
  assert.equal((await send({ id, text: "Two." })).reason, "ID_REUSED");
  passTime(3 * DAY_MS);
  deleteOldLinkData(context);
  assert.equal(count("link_message_ids"), 0);
  assert.equal((await send({ id, text: "Two." })).reason, "ID_REUSED");
  assert.equal(count("link_messages"), 1);
});

test("an id is kept for as long as its message could come again", async () => {
  const { context, passTime, write, receive } = createLinkedServer();
  const message = await write({ sentAt: context.now + MAX_CLOCK_LEAD_MS });
  const first = await receive(message);
  passTime(MESSAGE_LIFE_MS + MAX_CLOCK_LEAD_MS);
  deleteOldLinkData(context);
  assert.deepEqual(await receive(message), { ...first, isNew: false });
  passTime(1000);
  assert.equal((await receive(message)).reason, "EXPIRED");
});

test("a message outside what both owners confirmed is refused", async () => {
  const { send, count } = createLinkedServer();
  assert.equal((await send({ details: { terms_version: 2 } })).reason, "TERMS_CHANGED");
  assert.equal((await send({ thread: randomUUID() })).reason, "WRONG_THREAD");
  assert.equal((await send({ text: "a\u200bb" })).reason, "TEXT_REFUSED");
  assert.equal((await send({ text: "x".repeat(8001) })).reason, "TEXT_REFUSED");
  assert.equal((await send({ text: `${" ".repeat(8000)}x` })).reason, "TEXT_REFUSED");
  assert.equal((await send({ text: `sk-${"a".repeat(40)}` })).reason, "TEXT_REFUSED");
  for (const name of ["author", "on_behalf_of"]) {
    const from = { orchestration: "sams-system", author: SAM, [name]: { ...SAM, name: "S\nam" } };
    assert.equal((await send({ details: { from } })).reason, "TEXT_REFUSED", name);
  }
  assert.equal(count("link_messages"), 0);
  assert.equal((await send({ text: "x".repeat(8000) })).isAccepted, true);
});

test("a pause by anyone here stops messages, and each pause ends by itself", async () => {
  const { context, ada, send } = createLinkedServer();
  const actor = /** @type {const} */ ({ personId: ada, via: "page" });
  const paused = { isAccepted: false, reason: "PAUSED", retryAfterMs: LINK_LIMITS.pauseRetryMs };
  pauseLink(context, LINK_ID, "owner");
  assert.deepEqual(await send({}), paused);
  setPaused(context, actor, { isPaused: true });
  resumeLink(context, LINK_ID, "owner");
  assert.deepEqual(await send({}), paused);
  setServerPaused(context, actor, { isPaused: true });
  setPaused(context, actor, { isPaused: false });
  assert.deepEqual(await send({}), paused);
  setServerPaused(context, actor, { isPaused: false });
  assert.equal((await send({})).isAccepted, true);
});

test("a link that can't be used at all looks like one that doesn't exist", async () => {
  const refusal = { isAccepted: false, reason: "NOT_ACCEPTED" };
  /** @type {((server: ReturnType<typeof createLinkedServer>) => void)[]} */
  const changes = [
    ({ context }) => endLink(context, LINK_ID, "page"),
    ({ context }) => deleteLink(context, LINK_ID),
    ({ context }) => pauseLink(context, LINK_ID, "restored"),
    ({ sql, ada }) => sql.exec("UPDATE people SET status = 'removed' WHERE id = ?", ada),
    ({ context }) => {
      const replaced = { ...confirmation, publicKey: newKey.publicKey };
      confirmLink(context, LINK_ID, replaced, ownKey.publicKey);
    },
  ];
  for (const change of changes) {
    const before = createLinkedServer();
    change(before);
    assert.deepEqual(await before.send({}), refusal, String(change));
    // The same while a signature is being checked.
    const during = createLinkedServer();
    const message = await during.write();
    const answer = await during.receive(message, () => change(during));
    assert.deepEqual(answer, refusal, String(change));
    assert.equal(during.count("link_messages"), 0);
  }
  const waiting = createLinkedServer();
  addLink(waiting.context, { id: "not-confirmed-yet", ownerId: waiting.ada, name: "Eve's system" });
  assert.equal(findOpenLink(waiting.context, "not-confirmed-yet"), null);
  assert.equal(findOpenLink(waiting.context, null), null);
});

test("a new key keeps the thread and its messages", async () => {
  const { context, send, count, threadId } = createLinkedServer();
  await send({});
  confirmLink(context, LINK_ID, { ...confirmation, publicKey: newKey.publicKey }, ownKey.publicKey);
  assert.equal(findOpenLink(context, LINK_ID)?.threadId, threadId);
  assert.equal((await send({ key: newKey })).isAccepted, true);
  assert.equal(count("link_messages"), 2);
});

test("no two links share a key or a name, and no link has the server's own", () => {
  const { context, ada } = createLinkedServer();
  assert.throws(() => addLink(context, { id: "b", ownerId: ada, name: "SAM'S SYSTEM" }));
  addLink(context, { id: "b", ownerId: ada, name: "Eve's system" });
  assert.throws(() => confirmLink(context, "b", confirmation, ownKey.publicKey));
  const own = { ...confirmation, publicKey: ownKey.publicKey };
  assert.throws(() => confirmLink(context, "b", own, ownKey.publicKey), /own key/);
  const sameName = { ...confirmation, publicKey: newKey.publicKey, sender: "adas-server" };
  assert.throws(() => confirmLink(context, "b", sameName, ownKey.publicKey), /same name/);
  const newOwner = { ...confirmation, publicKey: newKey.publicKey, otherSignInId: "github:3" };
  assert.throws(() => confirmLink(context, LINK_ID, newOwner, ownKey.publicKey), /another owner/);
  endLink(context, LINK_ID, "page");
  assert.throws(() => confirmLink(context, LINK_ID, confirmation, ownKey.publicKey), /has ended/);
  confirmLink(context, "b", confirmation, ownKey.publicKey);
});

test("each limit gives the time when a message can come again", async () => {
  const { passTime, send } = createLinkedServer();
  const fill = async (/** @type {number} */ messages) => {
    for (let index = 0; index < messages; index++) {
      assert.equal((await send({})).isAccepted, true);
    }
  };
  await fill(LINK_LIMITS.messagesPerHour);
  const refused = await send({});
  assert.deepEqual(refused, { isAccepted: false, reason: "LIMIT_REACHED", retryAfterMs: HOUR_MS });
  for (let hour = 1; hour < LINK_LIMITS.messagesPerDay / LINK_LIMITS.messagesPerHour; hour++) {
    passTime(HOUR_MS);
    await fill(LINK_LIMITS.messagesPerHour);
  }
  passTime(HOUR_MS);
  const { reason, retryAfterMs } = await send({});
  assert.equal(reason, "LIMIT_REACHED");
  passTime(retryAfterMs);
  assert.equal((await send({})).isAccepted, true);
});

test("refused messages write one line a minute, and none without the right signature", async () => {
  const { context, passTime, send, count } = createLinkedServer();
  const before = count("link_log");
  for (let index = 0; index < 5; index++) await send({ key: newKey });
  assert.equal(count("link_log"), before);
  for (let index = 0; index < 5; index++) {
    await send({ thread: randomUUID() });
    await send({ text: "a\u200bb" });
  }
  assert.equal(count("link_log"), before + 1);
  passTime(60_000);
  await send({ thread: randomUUID() });
  assert.equal(count("link_log"), before + 2);
  assert.equal(context.sql.exec("SELECT * FROM link_messages").toArray().length, 0);
});

test("without the link's key, a message is asked for again and not lost", async () => {
  const { keys, write, receive, count } = createLinkedServer();
  const message = await write();
  const key = keys.get(LINK_ID);
  keys.delete(LINK_ID);
  const { reason, retryAfterMs } = await receive(message);
  assert.equal(reason, "UNAVAILABLE");
  assert.ok(retryAfterMs > 0);
  assert.equal(count("link_message_ids"), 0);
  keys.set(LINK_ID, /** @type {Buffer} */ (key));
  assert.equal((await receive(message)).isAccepted, true);
});

test("messages go after 180 days, and the log after 90", async () => {
  const { context, passTime, send, count } = createLinkedServer();
  await send({});
  passTime(180 * DAY_MS - 1);
  deleteOldLinkData(context);
  assert.equal(count("link_messages"), 1);
  assert.equal(count("link_log"), 0);
  passTime(1);
  deleteOldLinkData(context);
  assert.equal(count("link_messages"), 0);
});

test("ending keeps a link's messages, and deleting takes everything with its key", async () => {
  const { context, sql, send, count } = createLinkedServer();
  await send({});
  pauseLink(context, LINK_ID, "owner");
  endLink(context, LINK_ID, "link");
  assert.equal(count("link_messages"), 1);
  assert.equal(count("link_unused_keys"), 0);
  deleteLink(context, LINK_ID);
  for (const table of [
    "links",
    "link_confirmations",
    "link_pauses",
    "link_messages",
    "link_message_ids",
  ]) {
    assert.equal(count(table), 0, table);
  }
  const unused = sql.exec("SELECT * FROM link_unused_keys").toArray();
  assert.deepEqual(unused, [{ link_id: LINK_ID, delete_at: 0 }]);
});

test("deleting a person takes their links along, with the keys", () => {
  const { context, sql, count, invite } = createLinkedServer();
  const sam = invite("Sam", "github:2");
  addLink(context, { id: "sams-link", ownerId: sam, name: "Eve's system" });
  sql.exec("DELETE FROM people WHERE id = ?", sam);
  assert.equal(count("links"), 1);
  assert.equal(sql.exec("SELECT * FROM link_unused_keys").toArray()[0].link_id, "sams-link");
});

/** Links whose changes are also counted in KV, and a way to put the database's number back. */
function createMarkedServer() {
  const server = createLinkedServer();
  const { context, sql } = server;
  const namespace = createFakeKeyNamespace();
  const isOpen = () => findOpenLink(context, LINK_ID) !== null;
  /** Forgets every mark after the first few, as a database from before them would. */
  const putBack = (/** @type {number} */ kept) =>
    sql.exec("DELETE FROM link_marks WHERE number > ?", kept);
  return { ...server, namespace, isOpen, putBack };
}

test("a database that was put back pauses every link until its owner resumes it", async () => {
  const { context, namespace, isOpen, putBack } = createMarkedServer();
  await pauseAfterRestore(context, namespace);
  assert.equal(isOpen(), true, "nothing has happened yet");
  restrictLinks(context, () => {});
  await saveMarkOutside(context, namespace);
  await pauseAfterRestore(context, namespace);
  assert.equal(isOpen(), true, "the database knows the mark in KV");
  putBack(0);
  await pauseAfterRestore(context, namespace);
  assert.equal(isOpen(), false);
  await widenLinks(context, namespace, () => resumeLink(context, LINK_ID, "restored"));
  await pauseAfterRestore(context, namespace);
  assert.equal(isOpen(), true);
});

test("no change hides that the database was put back", async () => {
  for (const change of ["widen", "restrict", "restrict twice"]) {
    const { context, namespace, isOpen, putBack } = createMarkedServer();
    for (let index = 0; index < 3; index++) restrictLinks(context, () => {});
    await saveMarkOutside(context, namespace);
    putBack(1);
    if (change === "widen") await widenLinks(context, namespace, () => {});
    else {
      restrictLinks(context, () => {});
      if (change === "restrict twice") restrictLinks(context, () => {});
      await saveMarkOutside(context, namespace);
    }
    assert.equal(isOpen(), false, change);
  }
});

test("a pause holds without KV, and letting more through doesn't happen without it", async () => {
  const { context, isOpen } = createMarkedServer();
  const broken = {
    get: async () => new Map([["link-mark", null]]),
    put: async () => {
      throw new Error("KV is down.");
    },
  };
  let isWidened = false;
  await assert.rejects(widenLinks(context, broken, () => (isWidened = true)));
  assert.equal(isWidened, false);
  restrictLinks(context, () => endLink(context, LINK_ID, "page"));
  assert.equal(isOpen(), false);
  assert.notEqual(readNewestMark(context), null);
  await assert.rejects(saveMarkOutside(context, broken));
});

test("letting more in isn't mistaken for a restore while KV is being written", async () => {
  const { context, namespace, isOpen, putBack } = createMarkedServer();
  pauseLink(context, LINK_ID, "owner");
  const busy = {
    ...namespace,
    put: async (/** @type {string} */ name, /** @type {string} */ value) => {
      await namespace.put(name, value);
      // A message that arrives now looks too.
      await pauseAfterRestore(context, namespace);
    },
  };
  await widenLinks(context, busy, () => resumeLink(context, LINK_ID, "owner"));
  assert.equal(isOpen(), true);
  assert.equal(findOpenLink(context, LINK_ID)?.isPaused, false);
  putBack(0);
  await pauseAfterRestore(context, namespace);
  assert.equal(isOpen(), false, "a database from before the change is noticed");
});

test("a change that fails leaves everything as it was", async () => {
  const { context, namespace, isOpen } = createMarkedServer();
  const stop = () => {
    throw new Error("Stopped.");
  };
  await assert.rejects(widenLinks(context, namespace, stop));
  await pauseAfterRestore(context, namespace);
  assert.equal(isOpen(), true);
});

test("a mark goes once KV can't show it anymore, and never the one that KV holds", async () => {
  const { context, passTime, namespace, isOpen, count } = createMarkedServer();
  for (let index = 0; index < 3; index++) restrictLinks(context, () => {});
  await saveMarkOutside(context, namespace);
  assert.equal(count("link_marks"), 3, "KV may still show an older one for a while");
  passTime(DAY_MS);
  restrictLinks(context, () => {});
  const broken = { ...namespace, put: () => Promise.reject(new Error("KV is down.")) };
  await assert.rejects(saveMarkOutside(context, broken));
  await pauseAfterRestore(context, namespace);
  assert.equal(isOpen(), true);
  const before = new Map(namespace.stored);
  await saveMarkOutside(context, namespace);
  assert.equal(count("link_marks"), 2);
  restrictLinks(context, () => {});
  await saveMarkOutside(context, namespace);
  const late = {
    ...namespace,
    get: async () => new Map([["link-mark", before.get("link-mark") ?? null]]),
  };
  await pauseAfterRestore(context, late);
  assert.equal(isOpen(), true, "the mark before the newest two is still known");
});

test("messages make a new mark at most once an hour", () => {
  const { context, passTime, count } = createMarkedServer();
  markNewMessage(context);
  passTime(HOUR_MS - 1);
  markNewMessage(context);
  assert.equal(count("link_marks"), 1);
  passTime(1);
  markNewMessage(context);
  assert.equal(count("link_marks"), 2);
});
