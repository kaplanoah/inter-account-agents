import test from "node:test";
import assert from "node:assert/strict";
import { GUARD_REFUSAL } from "../worker/src/core/guard.js";
import { CONTENT_COLUMNS, UNREADABLE_TEXT, encryptContent } from "../worker/src/core/content.js";
import { ENCRYPTED_MARK } from "../worker/src/core/encryption.js";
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
  server.run(ada, "page", "sendMessage", { conversationId, text: "Is Thursday free?" });
  server.run(sam, "page", "sendMessage", { conversationId, text: "It is." });
  const code = server.wake().find(({ personId }) => personId === ada)?.code ?? "";
  server.openTurn(ada, code);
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

/**
 * Another conversation, where Sam's background Claude asked for something, and a chat has drafted it.
 * @param {{ server: ReturnType<typeof createTestServer>, ada: string, sam: string }} people
 */
function addWaitingShare({ server, ada, sam }) {
  server.openConversation(sam, ada);
  const code = server.wake().find(({ personId }) => personId === sam)?.code ?? "";
  server.openTurn(sam, code);
  server.run(sam, "background", "finishTurn", {
    code,
    outcome: "needs_owner",
    note: "Which place?",
    nextStep: "Name a place.",
    needs: "A place you like.",
  });
  const { openRequestId: requestId } =
    server
      .run(sam, "page", "readOverview")
      .conversations.find(({ state }) => state === "share_wanted") ?? {};
  assert.ok(requestId);
  const wanted = "The noodle place.";
  const { code: shareCode } = server.run(sam, "page", "makeShareCode", { requestId, wanted });
  server.run(sam, "chat", "proposeShare", { code: shareCode, text: "The noodle bar." });
  return { read: () => server.run(sam, "page", "readRequest", { requestId }) };
}

/** @param {ReturnType<typeof createTestServer>} server */
const listStoredTexts = ({ sql }) =>
  CONTENT_COLUMNS.flatMap(({ table, column }) =>
    sql
      .exec(`SELECT ${column} AS text FROM ${table} WHERE ${column} <> ''`)
      .toArray()
      .map(({ text }) => ({ column: `${table}.${column}`, text })),
  );

test("everything people and their Claudes write is stored encrypted", () => {
  const full = createFullConversation();
  addWaitingShare(full);
  const { server } = full;
  const stored = listStoredTexts(server);
  assert.equal(new Set(stored.map(({ column }) => column)).size, CONTENT_COLUMNS.length);
  for (const { column, text } of stored) assert.ok(text.startsWith(ENCRYPTED_MARK), column);
});

test("text put in the database without encryption is never shown", () => {
  const full = createFullConversation();
  const { server, read } = full;
  const request = addWaitingShare(full);
  for (const { table, column } of CONTENT_COLUMNS) {
    server.sql.exec(`UPDATE ${table} SET ${column} = 'planted' WHERE ${column} <> ''`);
  }
  const shown = JSON.stringify([read(), request.read()]);
  assert.doesNotMatch(shown, /planted/);
  assert.ok(shown.includes(UNREADABLE_TEXT));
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
  server.openTurn(ada, code);
  server.run(sam, "page", "sendMessage", { conversationId, text: "Friday works" });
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
  assert.equal(
    server.refuse(ada, "background", "openTurn", { code, guardAnswer: GUARD_REFUSAL }),
    "unreadable",
  );
  assert.equal(
    server.refuse(ada, "page", "sendMessage", { conversationId, text: "Hello" }),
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
  const full = createFullConversation();
  addWaitingShare(full);
  const { server } = full;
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
