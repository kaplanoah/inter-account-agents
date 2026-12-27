import test from "node:test";
import assert from "node:assert/strict";
import { ConversationKeys } from "../worker/src/conversation-keys.js";
import { findNextDueTime } from "../worker/src/core/housekeeping.js";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { deleteUnusedKeys, loadKeys, prepareConversation } from "../worker/src/key-upkeep.js";
import { needsKeys } from "../worker/src/operations.js";
import { createFakeKeyNamespace } from "./fake-key-namespace.js";
import { createTestServer } from "./test-server.js";

const SECRET = "x".repeat(32);

/** A server whose keys are kept as the store keeps them. */
function createKeyedServer() {
  const server = createTestServer();
  const sam = server.invite("Sam", "github:2");
  const namespace = createFakeKeyNamespace();
  const keys = new ConversationKeys(namespace, SECRET);
  server.context.findKey = keys.find;
  /** Starts a conversation the way the store does. */
  const propose = async () => {
    server.context.newConversationId = await prepareConversation(server.context, keys);
    return server.propose(server.ada, sam);
  };
  return { server, sam, namespace, keys, propose };
}

test("a key comes back from KV, and only with the server's own secret", async () => {
  const namespace = createFakeKeyNamespace();
  const keys = new ConversationKeys(namespace, SECRET);
  const ids = Array.from({ length: 150 }, (_, index) => `conversation-${index}`);
  for (const id of ids) await keys.create(id);
  const key = keys.find(ids[149]);
  assert.ok(key);
  const stored = namespace.stored.get(`conversation-key:${ids[149]}`) ?? "";
  assert.ok(!stored.includes(key.toString("base64url")), "a copy of KV opens nothing");

  const later = new ConversationKeys(namespace, SECRET);
  assert.equal(later.find(ids[149]), null);
  await later.load(ids, 0);
  assert.deepEqual(later.find(ids[149]), key);

  const other = new ConversationKeys(namespace, "y".repeat(32));
  await other.load(ids, 0);
  assert.equal(other.find(ids[149]), null);
});

test("a key moved to another conversation doesn't open", async () => {
  const namespace = createFakeKeyNamespace();
  await new ConversationKeys(namespace, SECRET).create("one");
  namespace.stored.set("conversation-key:two", namespace.stored.get("conversation-key:one") ?? "");
  const keys = new ConversationKeys(namespace, SECRET);
  await keys.load(["two"], 0);
  assert.equal(keys.find("two"), null);
});

test("a key KV doesn't show yet is looked for again", async () => {
  const namespace = createFakeKeyNamespace();
  await new ConversationKeys(namespace, SECRET).create("one");
  const stored = namespace.stored.get("conversation-key:one") ?? "";
  namespace.stored.clear();
  const keys = new ConversationKeys(namespace, SECRET);
  await keys.load(["one"], 0);
  assert.equal(keys.find("one"), null);
  namespace.stored.set("conversation-key:one", stored);
  await keys.load(["one"], 59_000);
  assert.equal(keys.find("one"), null, "a lost key isn't asked for with every request");
  await keys.load(["one"], 60_000);
  assert.ok(keys.find("one"));
});

test("deleting a conversation deletes its key at once, and keeps the others", async () => {
  const { server, namespace, keys, propose } = createKeyedServer();
  const first = await propose();
  const second = await propose();
  await deleteUnusedKeys(server.context, keys);
  assert.equal(namespace.stored.size, 2);
  server.run(server.ada, "page", "deleteConversation", first);
  await deleteUnusedKeys(server.context, keys);
  assert.deepEqual([...namespace.stored.keys()], [`conversation-key:${second.conversationId}`]);
  assert.equal(keys.find(first.conversationId), null);
  assert.deepEqual(server.sql.exec("SELECT * FROM unused_keys").toArray(), []);
});

test("a key that can't be deleted is tried again later, not in a loop", async () => {
  const { server, namespace, keys, propose } = createKeyedServer();
  const conversation = await propose();
  server.run(server.ada, "page", "deleteConversation", conversation);
  const deleteFromNamespace = namespace.delete;
  namespace.delete = () => Promise.reject(new Error("KV is away"));
  await assert.rejects(deleteUnusedKeys(server.context, keys), /KV is away/);
  assert.equal(findNextDueTime(server.context), server.context.now + LIMITS.keyRetryMs);
  namespace.delete = deleteFromNamespace;
  server.passTime(LIMITS.keyRetryMs);
  await deleteUnusedKeys(server.context, keys);
  assert.equal(namespace.stored.size, 0);
});

test("the key of a conversation that was refused goes again", async () => {
  const { server, namespace, keys } = createKeyedServer();
  await prepareConversation(server.context, keys);
  await deleteUnusedKeys(server.context, keys);
  assert.equal(namespace.stored.size, 1, "it may still be about to start");
  server.passTime(LIMITS.keyRetryMs);
  await deleteUnusedKeys(server.context, keys);
  assert.equal(namespace.stored.size, 0);
});

test("only a conversation that may start is counted, before its key is made", () => {
  const { server, sam } = createKeyedServer();
  const draft = { friendId: sam, topic: "Dinner", goal: "Pick a time." };
  const refusals = /** @type {const} */ ([
    ["unknown_friend", { ...draft, friendId: "nobody" }],
    ["too_long", { ...draft, topic: "x".repeat(LIMITS.topicLength + 1) }],
    ["too_long", { ...draft, goal: "x".repeat(LIMITS.briefPartLength + 1) }],
    ["bad_number", { ...draft, days: LIMITS.maxBriefDays + 1 }],
  ]);
  for (const [code, input] of refusals) {
    assert.equal(server.refuse(server.ada, "chat", "countNewConversation", input), code);
  }
  assert.ok(!server.listActions().includes("start_conversation"));
  for (let count = 0; count < LIMITS.newConversationsPerPersonPerDay; count++) {
    server.run(server.ada, "chat", "countNewConversation", draft);
  }
  assert.equal(
    server.refuse(server.ada, "chat", "countNewConversation", draft),
    "too_many_new_conversations",
  );
  server.passTime(DAY_MS);
  server.run(server.ada, "chat", "countNewConversation", draft);
});

test("nobody gets a key past the limit on open conversations", () => {
  const server = createTestServer();
  const sam = server.invite("Sam", "github:2");
  for (let count = 0; count < LIMITS.maxOpenConversationsPerPerson; count++) {
    server.run(server.ada, "chat", "proposeBrief", { friendId: sam, topic: "T", goal: "G" });
  }
  const draft = { friendId: sam, topic: "T", goal: "G" };
  assert.equal(
    server.refuse(server.ada, "chat", "countNewConversation", draft),
    "too_many_conversations",
  );
});

test("stopping and deleting never wait for a key", () => {
  for (const name of /** @type {const} */ (["pause", "setServerPaused", "deleteConversation"])) {
    assert.equal(needsKeys(name), false, name);
  }
  assert.equal(needsKeys("readConversation"), true);
});

test("no conversation starts if its key can't be stored", async () => {
  const { server, namespace, keys } = createKeyedServer();
  namespace.put = () => Promise.reject(new Error("KV is away"));
  await assert.rejects(prepareConversation(server.context, keys), /KV is away/);
  assert.deepEqual(server.sql.exec("SELECT * FROM conversations").toArray(), []);
});

test("a server that starts again finds the keys of its conversations", async () => {
  const { server, namespace, propose } = createKeyedServer();
  const { conversationId } = await propose();
  const keys = new ConversationKeys(namespace, SECRET);
  await loadKeys(server.context, keys);
  assert.ok(keys.find(conversationId));
});
