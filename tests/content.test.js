import test from "node:test";
import assert from "node:assert/strict";
import { ConversationKeys } from "../worker/src/conversation-keys.js";
import {
  CONTENT_COLUMNS,
  UNREADABLE_TEXT,
  encryptContent,
  readContent,
} from "../worker/src/core/content.js";
import { ENCRYPTED_MARK } from "../worker/src/core/encryption.js";
import { encryptOldContent } from "../worker/src/key-upkeep.js";
import { createFakeKeyNamespace } from "./fake-key-namespace.js";
import { createTestServer, finishSetup } from "./test-server.js";

const HOUR_MS = 60 * 60 * 1000;

/** A conversation that has used every column that holds someone's words. */
function createFullConversation() {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  for (const personId of [ada, sam]) finishSetup(server, personId);
  const briefs = { mayShare: "My free evenings.", mayAgree: "A time and a place." };
  const conversationId = server.openConversation(ada, sam, { starterBrief: briefs });
  server.run(ada, "chat", "sendMessage", { conversationId, text: "Is Thursday free?" });
  server.run(sam, "chat", "sendMessage", { conversationId, text: "It is." });
  const code = server.wake().find(({ personId }) => personId === ada)?.code ?? "";
  server.run(ada, "background", "openTurn", { code });
  server.run(ada, "background", "finishTurn", {
    code,
    outcome: "done",
    note: "Dinner on Thursday.",
    nextStep: "Book a table.",
    action: {
      kind: "calendar_event",
      title: "Dinner with Sam",
      startsAt: new Date(server.context.now + 48 * HOUR_MS).toISOString().replace(".000", ""),
      timeZone: "America/New_York",
      place: "The noodle bar",
    },
  });
  const read = () => ({
    conversations: [ada, sam].map((id) =>
      server.run(id, "page", "readConversation", { conversationId }),
    ),
    overviews: [ada, sam].map((id) => server.run(id, "page", "readOverview")),
  });
  return { server, ada, sam, conversationId, read };
}

/** @param {ReturnType<typeof createTestServer>} server */
const listStoredTexts = ({ sql }) =>
  CONTENT_COLUMNS.flatMap(({ table, column }) =>
    sql
      .exec(`SELECT ${column} AS text FROM ${table} WHERE ${column} <> ''`)
      .toArray()
      .map(({ text }) => ({ column: `${table}.${column}`, text })),
  );

/**
 * Puts every text back the way the version before encryption stored it.
 * @param {ReturnType<typeof createTestServer>} server
 */
function makeReadable({ context, sql }) {
  for (const { table, column, conversation, owner } of CONTENT_COLUMNS) {
    const rows = sql
      .exec(
        `SELECT rowid AS row, ${conversation} AS conversation_id, ${owner} AS owner_id,
           ${column} AS text FROM ${table} WHERE ${column} <> ''`,
      )
      .toArray();
    for (const { row, conversation_id: conversationId, owner_id: ownerId, text } of rows) {
      const words = readContent(context, { conversationId, column, ownerId }, text);
      sql.exec(`UPDATE ${table} SET ${column} = ? WHERE rowid = ?`, words, row);
    }
  }
}

test("everything people and their Claudes write is stored encrypted", () => {
  const { server } = createFullConversation();
  const stored = listStoredTexts(server);
  assert.equal(new Set(stored.map(({ column }) => column)).size, CONTENT_COLUMNS.length);
  for (const { column, text } of stored) assert.ok(text.startsWith(ENCRYPTED_MARK), column);
});

test("what an older version stored readable is encrypted, and reads the same", async () => {
  const { server, conversationId, read } = createFullConversation();
  read(); // The first look marks everything as read.
  const before = read();
  assert.match(JSON.stringify(before), /Is Thursday free.*Dinner with Sam/);
  makeReadable(server);
  assert.deepEqual(read(), before);
  const namespace = createFakeKeyNamespace();
  const keys = new ConversationKeys(namespace, "x".repeat(32));
  server.context.findKey = keys.find;
  await encryptOldContent(server.context, keys);
  assert.ok(namespace.stored.has(`conversation-key:${conversationId}`));
  const stored = listStoredTexts(server);
  for (const { column, text } of stored) assert.ok(text.startsWith(ENCRYPTED_MARK), column);
  assert.deepEqual(read(), before);
  await encryptOldContent(server.context, keys);
  assert.deepEqual(listStoredTexts(server), stored, "nothing is encrypted twice");
});

test("a conversation whose key is missing never gets a new one", async () => {
  const { server } = createFullConversation();
  const namespace = createFakeKeyNamespace();
  const keys = new ConversationKeys(namespace, "x".repeat(32));
  server.context.findKey = keys.find;
  const stored = listStoredTexts(server);
  await encryptOldContent(server.context, keys);
  assert.equal(namespace.stored.size, 0);
  assert.deepEqual(listStoredTexts(server), stored);
});

test("a failure halfway never leads to a key being replaced", async () => {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  for (const personId of [ada, sam]) finishSetup(server, personId);
  const ids = [server.openConversation(ada, sam), server.openConversation(ada, sam)];
  makeReadable(server);
  const namespace = createFakeKeyNamespace();
  const keys = new ConversationKeys(namespace, "x".repeat(32));
  server.context.findKey = keys.find;
  const put = namespace.put;
  let writes = 0;
  namespace.put = (name, value) =>
    ++writes === 2 ? Promise.reject(new Error("KV is away")) : put(name, value);
  await assert.rejects(encryptOldContent(server.context, keys), /KV is away/);
  const [started] = ids.filter((id) => keys.find(id) !== null);
  const stored = namespace.stored.get(`conversation-key:${started}`);
  assert.ok(stored);
  const topics = server.sql.exec("SELECT topic FROM conversations WHERE id = ?", started).toArray();
  assert.ok(topics[0].topic.startsWith(ENCRYPTED_MARK), "encrypted before the next key is made");

  // The server starts again, and KV doesn't show the key yet.
  const restarted = new ConversationKeys(namespace, "x".repeat(32));
  server.context.findKey = restarted.find;
  await encryptOldContent(server.context, restarted);
  assert.equal(namespace.stored.get(`conversation-key:${started}`), stored);
  assert.equal(namespace.stored.size, 2);
});

test("one encrypted text is enough to never make a conversation a new key", async () => {
  const server = createTestServer();
  const { ada } = server;
  const conversationId = server.openConversation(ada, server.invite("Sam", "github:2"));
  makeReadable(server);
  server.run(ada, "chat", "sendMessage", { conversationId, text: "One more thing" });
  const namespace = createFakeKeyNamespace();
  const keys = new ConversationKeys(namespace, "x".repeat(32));
  server.context.findKey = keys.find;
  await encryptOldContent(server.context, keys);
  assert.equal(namespace.stored.size, 0);
});

test("nobody starts an action they can't read", () => {
  const { server, ada, conversationId } = createFullConversation();
  const [{ id: actionId, changedAt }] = server.run(ada, "page", "readOverview").openActions;
  const key = server.keys.get(conversationId);
  assert.ok(key);
  server.keys.delete(conversationId);
  const approval = { actionId, seenAt: changedAt };
  assert.equal(server.refuse(ada, "page", "approveAction", approval), "unreadable");
  server.keys.set(conversationId, key);
  server.run(ada, "page", "approveAction", approval);
  server.keys.delete(conversationId);
  assert.equal(server.refuse(ada, "chat", "startAction", { actionId }), "unreadable");
  server.keys.set(conversationId, key);
  server.run(ada, "chat", "startAction", { actionId });
});

test("a turn that loses its key skips no messages", () => {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  for (const personId of [ada, sam]) finishSetup(server, personId);
  const conversationId = server.openConversation(ada, sam);
  const [{ code }] = server.wake();
  server.run(ada, "background", "openTurn", { code });
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Friday works" });
  const key = server.keys.get(conversationId);
  assert.ok(key);
  server.keys.delete(conversationId);
  assert.equal(server.refuse(ada, "background", "readNewMessages", { code }), "unreadable");
  server.keys.set(conversationId, key);
  const { messages } = server.run(ada, "background", "readNewMessages", { code });
  assert.deepEqual(
    messages.map(({ text }) => text),
    ["Friday works"],
  );
});

test("nobody approves or carries on what they can't read", () => {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  for (const personId of [ada, sam]) finishSetup(server, personId);
  const conversationId = server.openConversation(ada, sam);
  const { id: briefId } = server.run(ada, "chat", "proposeBrief", { conversationId, goal: "More" });
  const [{ code }] = server.wake();
  server.keys.delete(conversationId);
  assert.equal(server.refuse(ada, "page", "approveBrief", { briefId }), "unreadable");
  assert.equal(server.refuse(ada, "background", "openTurn", { code }), "unreadable");
  assert.equal(
    server.refuse(ada, "chat", "sendMessage", { conversationId, text: "Hello" }),
    "unreadable",
  );
});

test("without its key a conversation says it can't be read, and can still be deleted", () => {
  const { server, ada, sam, conversationId } = createFullConversation();
  const key = server.keys.get(conversationId);
  assert.ok(key);
  server.keys.delete(conversationId);
  server.run(sam, "page", "readConversation", { conversationId });
  server.keys.set(conversationId, key);
  const [{ unreadCount }] = server.run(sam, "page", "readOverview").conversations;
  assert.equal(unreadCount, 1, "nobody has read it, so it stays unread");
  server.keys.delete(conversationId);
  const conversation = server.run(ada, "page", "readConversation", { conversationId });
  assert.equal(conversation.topic, UNREADABLE_TEXT);
  assert.deepEqual(
    conversation.messages.map(({ text }) => text),
    [UNREADABLE_TEXT, UNREADABLE_TEXT],
  );
  assert.throws(
    () => encryptContent(server.context, { conversationId, column: "note", ownerId: ada }, "Hi"),
    { code: "unreadable" },
  );
  server.run(ada, "page", "deleteConversation", { conversationId });
});

test("a text moved to another person or column can't be read", () => {
  const { server, ada, sam, conversationId } = createFullConversation();
  server.sql.exec("UPDATE messages SET sender_id = ? WHERE sender_id = ?", sam, ada);
  server.sql.exec("UPDATE participants SET note = next_step WHERE person_id = ?", ada);
  const { messages, note } = server.run(ada, "page", "readConversation", { conversationId });
  assert.deepEqual(
    messages.map(({ text }) => text),
    [UNREADABLE_TEXT, "It is."],
  );
  assert.equal(note, UNREADABLE_TEXT);
});

test("no table holds readable words", () => {
  const { server } = createFullConversation();
  const words = /Dinner|Agree|evening|Thursday|It is|place|noodle|table/;
  for (const { name } of server.sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%'")
    .toArray()) {
    for (const row of server.sql.exec(`SELECT * FROM ${name}`).toArray()) {
      for (const [column, value] of Object.entries(row)) {
        if (typeof value === "string") assert.doesNotMatch(value, words, `${name}.${column}`);
      }
    }
  }
});
