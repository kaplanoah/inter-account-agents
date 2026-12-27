import test from "node:test";
import assert from "node:assert/strict";
import { CONTENT_COLUMNS, UNREADABLE_TEXT, encryptContent } from "../worker/src/core/content.js";
import { ENCRYPTED_MARK } from "../worker/src/core/encryption.js";
import { encryptReadableContent } from "../worker/src/core/old-content.js";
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

test("a conversation reads the same once its texts are encrypted", () => {
  const { server, read } = createFullConversation();
  read(); // The first look marks everything as read.
  const before = read();
  assert.match(JSON.stringify(before), /Is Thursday free.*Dinner with Sam/);
  encryptReadableContent(server.context);
  const stored = listStoredTexts(server);
  assert.equal(new Set(stored.map(({ column }) => column)).size, CONTENT_COLUMNS.length);
  for (const { column, text } of stored) assert.ok(text.startsWith(ENCRYPTED_MARK), column);
  assert.deepEqual(read(), before);
  encryptReadableContent(server.context);
  assert.deepEqual(listStoredTexts(server), stored, "nothing is encrypted twice");
});

test("without its key a conversation says it can't be read, and can still be deleted", () => {
  const { server, ada, conversationId } = createFullConversation();
  encryptReadableContent(server.context);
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
  encryptReadableContent(server.context);
  server.sql.exec("UPDATE messages SET sender_id = ? WHERE sender_id = ?", sam, ada);
  server.sql.exec("UPDATE participants SET note = next_step WHERE person_id = ?", ada);
  const { messages, note } = server.run(ada, "page", "readConversation", { conversationId });
  assert.deepEqual(
    messages.map(({ text }) => text),
    [UNREADABLE_TEXT, "It is."],
  );
  assert.equal(note, UNREADABLE_TEXT);
});

test("every column that holds free text is on the list", () => {
  const { server } = createFullConversation();
  const known = new Set(CONTENT_COLUMNS.map(({ table, column }) => `${table}.${column}`));
  const words = /Dinner|Agree|evening|Thursday|It is|place|noodle|table/;
  for (const { name } of server.sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%'")
    .toArray()) {
    for (const row of server.sql.exec(`SELECT * FROM ${name}`).toArray()) {
      for (const [column, value] of Object.entries(row)) {
        if (typeof value === "string" && words.test(value)) {
          assert.ok(known.has(`${name}.${column}`), `${name}.${column} holds words`);
        }
      }
    }
  }
});
