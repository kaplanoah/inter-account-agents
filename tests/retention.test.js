import test from "node:test";
import assert from "node:assert/strict";
import { tidyUp } from "../worker/src/core/housekeeping.js";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { listUnusedKeys } from "../worker/src/core/unused-keys.js";
import { createTestServer } from "./test-server.js";

function createPair() {
  const server = createTestServer();
  const sam = server.invite("Sam", "github:2");
  const start = () => {
    const conversationId = server.openConversation(server.ada, sam);
    server.run(server.ada, "chat", "sendMessage", { conversationId, text: "Hello" });
    return conversationId;
  };
  const end = (/** @type {string} */ conversationId) => {
    for (const personId of [server.ada, sam]) {
      server.run(personId, "chat", "stopConversation", { conversationId });
    }
  };
  const listIds = () =>
    server.sql
      .exec("SELECT id FROM conversations")
      .toArray()
      .map(({ id }) => id);
  const passDays = (/** @type {number} */ days) => {
    server.passTime(days * DAY_MS);
    tidyUp(server.context);
  };
  return { server, ada: server.ada, sam, start, end, listIds, passDays };
}

test("an ended conversation goes after 180 days, with everything in it", () => {
  const { server, start, end, passDays } = createPair();
  const conversationId = start();
  end(conversationId);
  passDays(180 - 1 / DAY_MS);
  assert.equal(server.sql.exec("SELECT * FROM messages").toArray().length, 1);
  assert.equal(server.sql.exec("SELECT * FROM briefs").toArray().length, 2);
  passDays(1 / DAY_MS);
  for (const table of [
    "messages",
    "briefs",
    "participants",
    "conversations",
    "conversation_lives",
  ]) {
    assert.deepEqual(server.sql.exec(`SELECT * FROM ${table}`).toArray(), [], table);
  }
  assert.deepEqual(listUnusedKeys(server.context), [conversationId], "its key goes too");
});

test("no message goes while its conversation is open, however old it is", () => {
  const { server, ada, sam, start, passDays } = createPair();
  const conversationId = start();
  for (let month = 0; month < 14; month++) {
    for (const personId of [ada, sam]) {
      const input = { conversationId, goal: "Go on.", days: 30 };
      const { id: briefId } = server.run(personId, "chat", "proposeBrief", input);
      server.run(personId, "page", "approveBrief", { briefId });
    }
    passDays(29);
  }
  const { status, messages } = server.run(ada, "page", "readConversation", { conversationId });
  assert.equal(status, "open");
  assert.deepEqual(
    messages.map(({ text }) => text),
    ["Hello"],
  );
});

test("a Claude can't keep a conversation open with proposals nobody approves", () => {
  const { server, ada, start, passDays } = createPair();
  const conversationId = start();
  const propose = () =>
    server.run(ada, "chat", "proposeBrief", { conversationId, goal: "Go on.", days: 30 });
  passDays(LIMITS.defaultBriefDays + 2);
  propose();
  passDays(4);
  const readStatus = () => server.run(ada, "page", "readConversation", { conversationId }).status;
  assert.equal(readStatus(), "open", "its owner has a week to decide");
  propose();
  passDays(1);
  assert.equal(readStatus(), "ended");
});

test("a new length covers only conversations that start after it", () => {
  const { server, ada, sam, start, end, listIds, passDays } = createPair();
  const before = start();
  server.run(ada, "page", "setLifeDays", { days: 30 });
  const after = start();
  for (const personId of [ada, sam]) {
    const read = (/** @type {string} */ conversationId) =>
      server.run(personId, "page", "readConversation", { conversationId }).lifeDays;
    assert.deepEqual([read(before), read(after)], [180, 30]);
  }
  end(before);
  end(after);
  passDays(30);
  assert.deepEqual(listIds(), [before]);
  passDays(150);
  assert.deepEqual(listIds(), []);
});

test("a conversation from before lengths were stored is kept 180 days", () => {
  const { server, ada, start, end, listIds, passDays } = createPair();
  const conversationId = start();
  server.sql.exec("DELETE FROM conversation_lives");
  server.run(ada, "page", "setLifeDays", { days: 30 });
  end(conversationId);
  passDays(179);
  assert.deepEqual(listIds(), [conversationId]);
  passDays(1);
  assert.deepEqual(listIds(), []);
});

test("only the host sets the length, only on the website, and only within the range", () => {
  const { server, ada, sam } = createPair();
  const set = { days: 60 };
  assert.equal(server.refuse(sam, "page", "setLifeDays", set), "host_only");
  assert.equal(server.refuse(ada, "chat", "setLifeDays", set), "not_allowed");
  assert.equal(server.refuse(ada, "background", "setLifeDays", set), "not_allowed");
  for (const days of [
    LIMITS.minConversationLifeDays - 1,
    LIMITS.maxConversationLifeDays + 1,
    60.5,
    NaN,
  ]) {
    assert.equal(server.refuse(ada, "page", "setLifeDays", { days }), "bad_number", String(days));
  }
  assert.equal(server.run(ada, "page", "readOverview").lifeDays, 180);
  for (const days of [LIMITS.minConversationLifeDays, LIMITS.maxConversationLifeDays]) {
    server.run(ada, "page", "setLifeDays", { days });
    assert.equal(server.run(ada, "page", "readOverview").lifeDays, days);
  }
});
