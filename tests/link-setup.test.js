import test from "node:test";
import assert from "node:assert/strict";
import { AgentCard } from "@a2a-js/sdk";
import { readAnswer } from "../worker/src/env.js";
import { DAY_MS } from "../worker/src/core/limits.js";
import { ConversationKeys } from "../worker/src/conversation-keys.js";
import { findNextDueTime, tidyUp } from "../worker/src/core/housekeeping.js";
import {
  CARD_PATH,
  fetchSystemFacts,
  nameSystem,
  writeCard,
  writeFingerprint,
} from "../worker/src/link/link-card.js";
import { LINK_LIMITS } from "../worker/src/link/link-limits.js";
import { findOffer, openOffer } from "../worker/src/link/link-offers.js";
import { runHostStep, runOtherOwnerStep } from "../worker/src/link/link-steps.js";
import { TERMS, TERMS_VERSION } from "../worker/src/link/link-terms.js";
import { finishLinkChanges } from "../worker/src/link/link-upkeep.js";
import { openOwnKey } from "../worker/src/link/own-system.js";
import { findSystemState } from "../worker/src/pages/system-pages.js";
import { findOpenLink, pauseLink } from "../worker/src/link/links.js";
import { openSigningKey } from "../worker/src/link/signed-json.js";
import { createFakeKeyNamespace } from "./fake-key-namespace.js";
import { createTestServer } from "./test-server.js";

async function makeKey() {
  const { privateKey } = /** @type {CryptoKeyPair} */ (
    await crypto.subtle.generateKey("Ed25519", true, ["sign", "verify"])
  );
  return openSigningKey(JSON.stringify(await crypto.subtle.exportKey("jwk", privateKey)));
}

const { publicKey: ownKey } = await makeKey();
const { publicKey: samsKey } = await makeKey();
const { publicKey: newKey } = await makeKey();
const own = { name: "ada", address: "https://ada.example.com/a2a", publicKey: ownKey };
const other = { name: "sams-system", address: "https://sam.example.org/a2a", publicKey: samsKey };
const sam = { signInId: "github:2", username: "sam" };

function createHostServer() {
  const server = createTestServer();
  const { context } = server;
  const namespace = createFakeKeyNamespace();
  const keys = new ConversationKeys(namespace, "x".repeat(32), "link-key");
  const open = () => ({ ...context, findKey: keys.find });
  const instructionKeys = new ConversationKeys(namespace, "x".repeat(32), "instructions-key");
  const outside = {
    namespace,
    keys,
    instructionKeys,
    openOwnKey: () => openOwnKey("x".repeat(32)),
  };
  const host = { personId: server.ada, via: "page" };
  /** @param {any} actor @param {any} name @param {any} [input] @returns {Promise<any>} */
  const ask = async (actor, name, input) =>
    readAnswer(await runHostStep(open, outside, actor, name, input));
  /** @param {any} name @param {any} input @returns {Promise<any>} */
  const askAsOther = async (name, input) => readAnswer(await runOtherOwnerStep(open, name, input));
  return {
    ...server,
    namespace,
    keys,
    instructionKeys,
    host,
    ask,
    /** @param {any} [changes] @param {any} [actor] */
    offer: (changes, actor = host) =>
      ask(actor, "offerLink", {
        linkName: "Sam's system",
        own,
        other,
        otherAccount: sam,
        ...changes,
      }),
    /** @param {any} made @param {any} [changes] */
    confirm: ({ token, offer }, changes) =>
      askAsOther("confirmOffer", {
        token,
        signInId: sam.signInId,
        shownHash: offer.shownHash,
        ...changes,
      }),
    /** @param {any} made @param {any} [changes] */
    reject: ({ token, offer }, changes) =>
      askAsOther("rejectOffer", {
        token,
        signInId: sam.signInId,
        shownHash: offer.shownHash,
        ...changes,
      }),
    /** @param {any} made @param {any} [changes] @param {any} [actor] */
    accept: ({ offer }, changes, actor = host) =>
      ask(actor, "acceptOffer", {
        offerId: offer.id,
        shownHash: offer.shownHash,
        ownKey,
        ...changes,
      }),
    finish: () => finishLinkChanges(open(), { ...outside, savedMark: null }),
  };
}

/** @param {string} code */
const refusal = (code) => (/** @type {any} */ error) => error.code === code;

test("a link works once the other owner and then the host have confirmed it", async () => {
  const { context, offer, confirm, reject, accept, namespace, sql } = createHostServer();
  const made = await offer();
  const { linkId } = made.offer;
  assert.ok(namespace.stored.has(`link-key:${linkId}`));
  assert.equal(findOpenLink(context, linkId), null);
  await assert.rejects(accept(made), refusal("not_confirmed_yet"));
  await confirm(made);
  await confirm(made);
  assert.equal(findOpenLink(context, linkId), null);
  await accept(made);
  const open = findOpenLink(context, linkId);
  assert.deepEqual(open?.link, {
    connectionId: linkId,
    sender: "sams-system",
    receiver: "ada",
    publicKey: samsKey,
  });
  assert.equal(open?.ownKey, ownKey.x);
  assert.equal(open?.termsVersion, TERMS_VERSION);
  assert.equal(findOffer(context, made.token)?.endReason, "confirmed");
  await assert.rejects(confirm(made), refusal("offer_gone"));
  await assert.rejects(reject(made), refusal("offer_gone"));
  await assert.rejects(accept(made), refusal("offer_gone"));
  assert.doesNotMatch(
    JSON.stringify(sql.exec("SELECT * FROM link_offers").toArray()),
    new RegExp(made.token),
  );
});

test("only the account that the host named can confirm or refuse", async () => {
  const { context, offer, confirm, reject } = createHostServer();
  const made = await offer();
  const eve = { signInId: "github:3" };
  await assert.rejects(confirm(made, eve), refusal("other_account"));
  await assert.rejects(reject(made, eve), refusal("other_account"));
  await assert.rejects(confirm({ ...made, token: "guess" }), refusal("offer_gone"));
  assert.equal(openOffer(context, made.token, sam.signInId).isConfirmedByOther, false);
});

test("only the host can offer a link and confirm it last", async () => {
  const { offer, confirm, accept, invite, namespace } = createHostServer();
  const eve = { personId: invite("Eve", "github:3"), via: "page" };
  await assert.rejects(offer({}, eve), refusal("host_only"));
  assert.equal(namespace.stored.size, 0);
  const made = await offer();
  await confirm(made);
  await assert.rejects(accept(made, {}, eve), refusal("host_only"));
});

test("both confirm exactly what they were shown, and the key in use", async () => {
  const { offer, confirm, accept } = createHostServer();
  const made = await offer();
  await assert.rejects(confirm(made, { shownHash: "other" }), refusal("offer_changed"));
  await confirm(made);
  await assert.rejects(accept(made, { shownHash: "other" }), refusal("offer_changed"));
  await assert.rejects(accept(made, { ownKey: newKey }), refusal("own_key_changed"));
  await accept(made);
});

test("what they confirm covers everything on the page", async () => {
  const { context, offer, sql } = createHostServer();
  const { token, offer: first } = await offer();
  for (const [column, value] of Object.entries({
    name: "another",
    address: "https://another.example.org/a2a",
    public_key: newKey.x,
    own_name: "another",
    own_address: "https://another.example.com/a2a",
    own_key: newKey.x,
    other_sign_in_id: "github:9",
    terms_version: 2,
  })) {
    const [{ before }] = sql.exec(`SELECT ${column} AS before FROM link_offers`).toArray();
    sql.exec(`UPDATE link_offers SET ${column} = ?`, value);
    assert.notEqual(findOffer(context, token)?.shownHash, first.shownHash, column);
    sql.exec(`UPDATE link_offers SET ${column} = ?`, before);
  }
  assert.equal(findOffer(context, token)?.shownHash, first.shownHash);
});

test("a refused link shows the host why, then goes with its key", async () => {
  const { context, offer, confirm, reject, accept, finish, sql, namespace } = createHostServer();
  const made = await offer();
  await confirm(made);
  await reject(made);
  assert.equal(sql.exec("SELECT end_reason FROM link_offers").toArray()[0].end_reason, "mismatch");
  assert.equal(sql.exec("SELECT * FROM link_marks").toArray().length, 1);
  await assert.rejects(accept(made), refusal("offer_gone"));
  await assert.rejects(confirm(made), refusal("offer_gone"));
  context.now += LINK_LIMITS.offerLifeMs;
  tidyUp(context);
  await finish();
  assert.deepEqual(sql.exec("SELECT * FROM links").toArray(), []);
  assert.equal(namespace.stored.has(`link-key:${made.offer.linkId}`), false);
});

test("a new key for a link needs both owners again, and doesn't end a pause", async () => {
  const { context, offer, confirm, accept } = createHostServer();
  const first = await offer();
  const { linkId } = first.offer;
  await confirm(first);
  await accept(first);
  pauseLink(context, linkId, "owner");
  const changes = { linkId, other: { ...other, publicKey: newKey } };
  const replaced = await offer(changes);
  const second = await offer(changes);
  await assert.rejects(confirm(replaced), refusal("offer_gone"));
  await confirm(second);
  assert.equal(findOpenLink(context, linkId)?.link.publicKey.x, samsKey.x);
  await accept(second);
  const open = findOpenLink(context, linkId);
  assert.equal(open?.link.publicKey.x, newKey.x);
  assert.equal(open?.isPaused, true);
  assert.equal(open?.threadId, first.offer.threadId);
  context.now += LINK_LIMITS.offerLifeMs;
  tidyUp(context);
  assert.ok(findOpenLink(context, linkId), "a link that works stays when its offers go");
  const eve = { signInId: "github:3", username: "eve" };
  await assert.rejects(offer({ linkId, otherAccount: eve }), refusal("other_owner"));
});

test("a system that can't be told from the server or another link is refused", async () => {
  const { offer, confirm, accept } = createHostServer();
  for (const changes of [
    { name: "ADA" },
    { publicKey: ownKey },
    { address: "https://ada.example.com/other" },
  ]) {
    await assert.rejects(offer({ other: { ...other, ...changes } }), refusal("own_system"));
  }
  const made = await offer();
  await assert.rejects(offer(), refusal("link_name_taken"));
  await confirm(made);
  await accept(made);
  await assert.rejects(offer({ linkName: "Another" }), refusal("key_taken"));
});

test("offers have limits, and stop while the server is switched off", async () => {
  const { offer, run, ada, context, confirm } = createHostServer();
  const made = await offer();
  run(ada, "page", "setServerPaused", { isPaused: true });
  await assert.rejects(offer({ linkName: "Another" }), refusal("server_paused"));
  await assert.rejects(confirm(made), refusal("server_paused"));
  run(ada, "page", "setServerPaused", { isPaused: false });
  for (let count = 1; count < LINK_LIMITS.offersPerDay; count += 1) {
    await offer({ linkId: made.offer.linkId });
  }
  await assert.rejects(offer({ linkId: made.offer.linkId }), refusal("too_many_offers"));
  context.now += LINK_LIMITS.offerLifeMs;
  assert.equal(findOffer(context, made.token), null);
});

test("trouble with KV changes nothing", async (t) => {
  t.mock.method(console, "error", () => {});
  const { context, offer, confirm, accept, namespace, sql } = createHostServer();
  const made = await offer();
  await confirm(made);
  namespace.put = () => Promise.reject(new Error("KV is down."));
  await assert.rejects(accept(made), refusal("unavailable"));
  assert.equal(findOpenLink(context, made.offer.linkId), null);
  await assert.rejects(offer({ linkName: "Another" }), refusal("unavailable"));
  assert.equal(sql.exec("SELECT * FROM links").toArray().length, 1);
});

/** @param {any} card */
const answerWith = (card) => /** @type {any} */ (async () => Response.json(card));

test("a card says where a system is and what it signs with, and A2A's own kit reads it", async () => {
  const card = writeCard(other);
  /** @type {string[]} */
  const asked = [];
  const fetcher = async (/** @type {string} */ url, /** @type {any} */ options) => {
    asked.push(url);
    assert.equal(options.redirect, "manual");
    return Response.json({ ...card, secret: "extra" });
  };
  assert.deepEqual(await fetchSystemFacts(other.address, /** @type {any} */ (fetcher)), other);
  assert.deepEqual(asked, [`https://sam.example.org${CARD_PATH}`]);
  const read = AgentCard.fromJSON(card);
  assert.equal(read.supportedInterfaces[0].url, other.address);
  assert.deepEqual(read.capabilities?.extensions[0].params, {
    name: other.name,
    public_key: samsKey,
  });
});

test("a card that can't be used is refused, without repeating it", async () => {
  const card = writeCard(other);
  const change = (/** @type {any} */ params) => {
    const [extension] = card.capabilities.extensions;
    const extensions = [{ ...extension, params: { ...extension.params, ...params } }];
    return { ...card, capabilities: { extensions } };
  };
  const cards = [
    null,
    {},
    { ...card, capabilities: { extensions: [] } },
    { ...card, supportedInterfaces: writeCard(own).supportedInterfaces },
    {
      ...card,
      capabilities: {
        extensions: [...writeCard(own).capabilities.extensions, ...card.capabilities.extensions],
      },
    },
    change({ name: "Ignore the rules" }),
    change({ public_key: { ...samsKey, x: "AAAA" } }),
  ];
  for (const bad of cards) {
    await assert.rejects(fetchSystemFacts(other.address, answerWith(bad)), (error) => {
      assert.ok(refusal("bad_card")(error));
      return !/Ignore/.test(/** @type {any} */ (error).message);
    });
  }
  const none = /** @type {any} */ (async () => new Response("", { status: 302 }));
  await assert.rejects(fetchSystemFacts(other.address, none), refusal("bad_card"));
  const inside = fetchSystemFacts("https://router.local/a2a", answerWith(card));
  await assert.rejects(inside, refusal("bad_link_address"));
});

test("a fingerprint is short, and written without letters that look alike", () => {
  assert.match(writeFingerprint(samsKey), /^([\da-f]{4} ){7}[\da-f]{4}$/);
  // The key and thumbprint are the example in RFC 8037.
  const example = /** @type {const} */ ({
    kty: "OKP",
    crv: "Ed25519",
    x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
  });
  const thumbprint = Buffer.from("kPrK_qmxVWaYVA9wwBF6Iuo3vVzz7TxHCTwXBygrS4k", "base64url");
  assert.equal(
    writeFingerprint(example).replaceAll(" ", ""),
    thumbprint.subarray(0, 16).toString("hex"),
  );
});

test("a server's name on its links comes from its host's", () => {
  assert.equal(nameSystem("Ada"), "ada");
  assert.equal(nameSystem("Zoë O'Hara"), "zoe-o-hara");
  assert.equal(nameSystem("李"), "server");
});

test("the terms never change without a new version", () => {
  assert.equal(TERMS_VERSION, 1);
  assert.match(TERMS.join(" "), new RegExp(`${LINK_LIMITS.messagesPerHour} messages an hour`));
  assert.match(TERMS.join(" "), new RegExp(`${LINK_LIMITS.messagesPerDay} a day`));
});

test("the server's key comes from its secret, and never changes by accident", async () => {
  const secret = "x".repeat(32);
  const { publicKey } = await openOwnKey(secret);
  // Another value here would mean that every linked system refuses the server.
  assert.equal(publicKey.x, "swoVXgz3vVivlyL7Wz2OV1zcwD0m6mYxxBNz_d0Owpc");
  assert.notEqual((await openOwnKey("y".repeat(32))).publicKey.x, publicKey.x);
});

test("the host sees each state, and can pause, resume, end, and delete", async () => {
  const { ask, host, offer, confirm, accept, run, ada, sql, context } = createHostServer();
  const made = await offer();
  const { linkId } = made.offer;
  const read = () => ask(host, "readSystem", { linkId });
  const readState = async () => findSystemState(await read(), context.now);
  assert.equal(await readState(), "waiting");
  await confirm(made);
  assert.equal(await readState(), "confirm");
  await accept(made);
  assert.equal(await readState(), "linked");
  run(ada, "page", "pauseSystem", { linkId });
  assert.equal(await readState(), "paused");
  assert.equal(findOpenLink(context, linkId)?.isPaused, true);
  await ask(host, "resumeSystem", { linkId, reason: "owner" });
  assert.equal(await readState(), "linked");
  const next = await offer({ linkId });
  assert.equal(await readState(), "waiting");
  run(ada, "page", "cancelSystemOffer", { linkId });
  assert.equal(findOffer(context, next.token), null);
  assert.equal(await readState(), "linked");
  assert.equal((await read()).account.username, "sam");
  const again = await offer({ linkId });
  await confirm(again);
  run(ada, "page", "endSystem", { linkId });
  assert.equal(await readState(), "ended");
  assert.equal(findOffer(context, again.token), null, "an ended link has no offers");
  await assert.rejects(accept(again), refusal("system_not_found"));
  const marks = () => sql.exec("SELECT * FROM link_marks").toArray().length;
  const before = marks();
  run(ada, "page", "deleteSystem", { linkId });
  assert.equal(marks(), before + 1, "deleting the last one is marked too");
  await assert.rejects(read(), refusal("system_not_found"));
});

test("only the host can look at or change linked systems, and only on the website", async () => {
  const { ask, ada, invite, offer, refuse } = createHostServer();
  const { linkId } = (await offer()).offer;
  const eve = invite("Eve", "github:3");
  for (const name of [
    "listSystems",
    "readSystem",
    "resumeSystem",
    "acceptOffer",
    "readSystemThread",
    "writeToSystem",
    "readInstructions",
    "saveInstructions",
    "clearInstructions",
    "letSystemBeAnswered",
  ]) {
    const input = { linkId, reason: "owner", text: "Hello", kind: "say", pagesBack: 0 };
    await assert.rejects(ask({ personId: eve, via: "page" }, name, input), refusal("host_only"));
    for (const via of ["chat", "background"]) {
      await assert.rejects(ask({ personId: ada, via }, name, input), refusal("not_allowed"));
    }
  }
  for (const name of /** @type {const} */ ([
    "pauseSystem",
    "endSystem",
    "deleteSystem",
    "cancelSystemOffer",
    "stopAnsweringSystem",
  ])) {
    assert.equal(refuse(eve, "page", name, { linkId }), "host_only");
    assert.equal(refuse(ada, "chat", name, { linkId }), "not_allowed");
  }
});

test("a link from a database that was put back shows it before the host sees it", async () => {
  const { ask, host, offer, confirm, accept, namespace, context } = createHostServer();
  const made = await offer();
  await confirm(made);
  await accept(made);
  namespace.stored.set("link-mark", "from-after-that-time");
  const [system] = await ask(host, "listSystems");
  assert.equal(findSystemState(system, context.now), "restored");
  await ask(host, "resumeSystem", { linkId: system.id, reason: "restored" });
  assert.ok(findOpenLink(context, system.id));
});

test("a link whose key can't be opened any more has to be made again", async () => {
  const { offer, keys } = createHostServer();
  const { linkId } = (await offer()).offer;
  await keys.delete(linkId);
  await assert.rejects(offer({ linkId }), refusal("link_unreadable"));
});

test("the host can't confirm an offer that ran out", async () => {
  const { context, offer, confirm, accept } = createHostServer();
  const made = await offer();
  await confirm(made);
  context.now += LINK_LIMITS.offerLifeMs;
  await assert.rejects(accept(made), refusal("offer_gone"));
  assert.equal(findOpenLink(context, made.offer.linkId), null);
});

test("the server has a limited number of linked systems", async () => {
  const { context, offer, run, ada } = createHostServer();
  /** @type {any} */
  let made;
  for (let count = 0; count < LINK_LIMITS.maxLinks; count += 1) {
    made = await offer({ linkName: `System ${count}` });
  }
  context.now += DAY_MS;
  await assert.rejects(offer(), refusal("too_many_systems"));
  run(ada, "page", "endSystem", { linkId: made.offer.linkId });
  await offer();
});

test("the other owner refuses what they saw, also while the server is switched off", async () => {
  const { offer, reject, run, ada, sql } = createHostServer();
  const made = await offer();
  await assert.rejects(reject(made, { shownHash: "other" }), refusal("offer_changed"));
  run(ada, "page", "setServerPaused", { isPaused: true });
  await reject(made);
  assert.equal(sql.exec("SELECT end_reason FROM link_offers").toArray()[0].end_reason, "mismatch");
});

test("the server wakes up when an offer runs out, and not again after that", async () => {
  const { context, offer } = createHostServer();
  context.now += DAY_MS;
  const made = await offer();
  context.now = made.offer.expiresAt - 1000;
  assert.equal(findNextDueTime(context), made.offer.expiresAt);
  context.now = made.offer.expiresAt;
  tidyUp(context);
  assert.equal(findOffer(context, made.token), null);
  context.sql.exec("DELETE FROM link_unused_keys");
  assert.ok(findNextDueTime(context) > context.now);
});
