import test from "node:test";
import assert from "node:assert/strict";
import {
  LINK_EXTENSION,
  MAX_CLOCK_LEAD_MS,
  MESSAGE_LIFE_MS,
  makeLinkMessage,
  openLinkMessage,
  readConnectionId,
} from "../worker/src/link/link-messages.js";
import { openSigningKey, signJson } from "../worker/src/link/signed-json.js";

const NOW = Date.UTC(2027, 0, 4, 12);
const ID = "0b6e3a52-8f0c-4f7e-9a55-2f4f3c1d7e10";
const ASSISTANT = /** @type {const} */ ({ type: "agent", id: "assistant" });
const SAM = /** @type {const} */ ({ type: "person", github_id: 2, name: "Sam" });

async function makeKey() {
  const { privateKey } = /** @type {CryptoKeyPair} */ (
    await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])
  );
  return openSigningKey(JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey)));
}

const signingKey = await makeKey();
const link = {
  connectionId: "connection-0123456789",
  sender: "sams-system",
  receiver: "adas-server",
  publicKey: signingKey.publicKey,
};

/** @param {{ sentAt?: number, text?: string, details?: any, key?: typeof signingKey }} [changes] */
const makeMessage = ({ sentAt = NOW, text = "Which nights?", details = {}, key } = {}) =>
  makeLinkMessage(
    {
      messageId: ID,
      contextId: "thread-0123456789",
      text,
      sentAt,
      details: {
        connection_id: link.connectionId,
        terms_version: 1,
        sequence: 7,
        from: { orchestration: link.sender, author: ASSISTANT, on_behalf_of: SAM },
        to: link.receiver,
        kind: "ask",
        ...details,
      },
    },
    key ?? signingKey,
  );

/** @param {any} message @param {any} [options] */
const open = async (message, options = {}) =>
  /** @type {any} */ (await openLinkMessage(message, { link, now: NOW, ...options }));

/** @param {any} message @param {(copy: any) => void} edit */
function change(message, edit) {
  const copy = structuredClone(message);
  edit(copy);
  return copy;
}

test("a message arrives with everything that was signed", async () => {
  const sent = await makeMessage();
  assert.equal(readConnectionId(sent), link.connectionId);
  const { isAccepted, message } = await open(JSON.parse(JSON.stringify(sent)));
  assert.equal(isAccepted, true);
  assert.deepEqual(message, {
    messageId: ID,
    contextId: "thread-0123456789",
    text: "Which nights?",
    details: {
      connection_id: link.connectionId,
      terms_version: 1,
      sequence: 7,
      sent_at: "2027-01-04T12:00:00Z",
      from: { orchestration: "sams-system", author: ASSISTANT, on_behalf_of: SAM },
      to: "adas-server",
      kind: "ask",
    },
  });
});

test("no part of a message can change after it was signed", async () => {
  const sent = await makeMessage({ details: { in_reply_to: "a-message-0123456789" } });
  /** @type {((copy: any) => void)[]} */
  const edits = [
    (copy) => (copy.parts[0].text = "Which days?"),
    (copy) => (copy.messageId = "another-id-0123456789"),
    (copy) => (copy.contextId = "another-thread-012345"),
    (copy) => (copy.parts[0].mediaType = "text/plain"),
    (copy) => copy.extensions.push("https://example.com/other"),
    (copy) => (copy.metadata["https://example.com/other"] = { note: "from someone else" }),
  ];
  const details = {
    terms_version: 2,
    sequence: 8,
    sent_at: "2027-01-04T11:59:59Z",
    from: { orchestration: "sams-system", author: SAM },
    kind: "say",
    in_reply_to: "another-id-0123456789",
    derived_from: ["another-id-0123456789"],
    unknown: true,
  };
  for (const [name, value] of Object.entries(details)) {
    edits.push((copy) => (copy.metadata[LINK_EXTENSION][name] = value));
  }
  edits.push((copy) => delete copy.metadata[LINK_EXTENSION].in_reply_to);
  for (const edit of edits) {
    const answer = await open(change(sent, edit));
    assert.deepEqual(answer, { isAccepted: false, reason: "NOT_ACCEPTED" }, String(edit));
  }
});

test("whoever isn't the linked system gets one and the same answer", async () => {
  const refusal = { isAccepted: false, reason: "NOT_ACCEPTED" };
  const sent = await makeMessage();
  assert.deepEqual(await open(sent, { link: null }), refusal);
  assert.deepEqual(await open(await makeMessage({ key: await makeKey() })), refusal);
  // Signed by the right system, but for another connection, another server, or as another system.
  const from = { orchestration: "eves-system", author: ASSISTANT };
  for (const details of [
    { connection_id: "connection-of-someone" },
    { to: "eves-server" },
    { from },
  ]) {
    assert.deepEqual(await open(await makeMessage({ details })), refusal);
  }
  // Even an old one, so its age gives nothing away.
  const old = await makeMessage({ sentAt: NOW - 2 * MESSAGE_LIFE_MS, key: await makeKey() });
  assert.deepEqual(await open(old), refusal);
});

test("this server's own message can't be sent back to it", async () => {
  const own = await makeKey();
  const from = { orchestration: link.receiver, author: ASSISTANT };
  const sent = await makeMessage({ key: own, details: { from, to: link.sender } });
  const answer = await open(sent, { link: { ...link, publicKey: own.publicKey } });
  assert.equal(answer.isAccepted, false);
});

test("a signature for another kind of document isn't one for a message", async () => {
  const sent = await makeMessage();
  for (const kind of ["agent-link.terms.v1", "agent-link.message.v2", "JOSE"]) {
    const copy = structuredClone(sent);
    const details = /** @type {any} */ (copy.metadata[LINK_EXTENSION]);
    delete details.signature;
    details.signature = await signJson(copy, { kind, signingKey });
    assert.equal((await open(copy)).isAccepted, false, kind);
  }
});

test("a message is valid for a day, with a little room for a clock that runs ahead", async () => {
  /** @type {[number, string | undefined][]} */
  const cases = [
    [NOW - MESSAGE_LIFE_MS, undefined],
    [NOW - MESSAGE_LIFE_MS - 1000, "EXPIRED"],
    [NOW + MAX_CLOCK_LEAD_MS, undefined],
    [NOW + MAX_CLOCK_LEAD_MS + 1000, "DATED_AHEAD"],
    [NOW + 365 * MESSAGE_LIFE_MS, "DATED_AHEAD"],
  ];
  for (const [sentAt, reason] of cases) {
    assert.equal((await open(await makeMessage({ sentAt }))).reason, reason);
  }
});

test("a time that doesn't exist, or is written another way, is refused", async () => {
  for (const time of [
    "2027-13-45T12:00:00Z",
    "2027-02-30T12:00:00Z",
    "2027-01-03T24:00:00Z",
    "2027-01-04T12:00:00.000Z",
    "2027-01-04T12:00:00+00:00",
    "+012027-01-04T12:00:00Z",
    "today",
  ]) {
    const sent = await makeMessage();
    const details = /** @type {any} */ (sent.metadata[LINK_EXTENSION]);
    delete details.signature;
    details.sent_at = time;
    details.signature = await signJson(sent, { kind: "agent-link.message.v1", signingKey });
    assert.equal((await open(sent)).reason, "NOT_ACCEPTED", time);
  }
});

test("what nobody can sign is refused, the same as for an unknown connection", async () => {
  const sent = await makeMessage({ key: await makeKey() });
  const tooDeep = JSON.parse("[".repeat(20) + "]".repeat(20));
  /** @type {((copy: any) => void)[]} */
  const edits = [
    (copy) => (copy.parts[0].text = "\ud800"),
    (copy) => (copy.metadata[LINK_EXTENSION].from.author = { ...SAM, name: "\ud800" }),
    (copy) => (copy.metadata["https://example.com/other"] = tooDeep),
  ];
  for (const edit of edits) {
    const message = change(sent, edit);
    const answer = await open(message);
    assert.deepEqual(answer, { isAccepted: false, reason: "NOT_ACCEPTED" }, String(edit));
    assert.deepEqual(answer, await open(message, { link: null }));
  }
});

test("the hash is the same for a second try, and differs for anything else", async () => {
  const sent = await makeMessage();
  const { hash } = await open(sent);
  assert.equal((await open(JSON.parse(JSON.stringify(sent)))).hash, hash);
  // Some readers of base64 skip what doesn't belong, so a signature can be written in many ways.
  const respelled = change(
    sent,
    (copy) => (copy.metadata[LINK_EXTENSION].signature.signature += "="),
  );
  const answer = await open(respelled);
  if (answer.isAccepted) assert.equal(answer.hash, hash);
  assert.notEqual((await open(await makeMessage({ text: "Which days?" }))).hash, hash);
});

test("a message that breaks the format is never sent", async () => {
  for (const details of [
    { kind: "order" },
    { sequence: 0 },
    { derived_from: [] },
    { to: "has spaces" },
    { from: { orchestration: "sams-system" } },
    { extra: 1 },
  ]) {
    await assert.rejects(makeMessage({ details }), JSON.stringify(details));
  }
});
