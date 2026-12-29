import test from "node:test";
import assert from "node:assert/strict";
import { tidyUp } from "../worker/src/core/housekeeping.js";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { listUnusedKeys } from "../worker/src/core/unused-keys.js";
import { createTestServer, finishSetup } from "./test-server.js";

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

test("each message goes 180 days after it was sent, and its conversation goes on", () => {
  const { server, ada, sam, start, passDays } = createPair();
  const conversationId = start();
  const listTexts = () =>
    server
      .run(ada, "page", "readConversation", { conversationId })
      .messages.map(({ text }) => text);
  passDays(100);
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Still on?" });
  passDays(80 - 1 / DAY_MS);
  assert.deepEqual(listTexts(), ["Hello", "Still on?"]);
  passDays(1 / DAY_MS);
  assert.deepEqual(listTexts(), ["Still on?"]);
  passDays(100);
  assert.deepEqual(listTexts(), []);
  const { status, topic, brief } = server.run(ada, "page", "readConversation", { conversationId });
  assert.deepEqual([status, topic], ["open", "Dinner this week"]);
  assert.equal(brief?.goal, "Agree on a time and place.");
  server.run(ada, "chat", "sendMessage", { conversationId, text: "Hello again" });
});

test("reports, questions, answers, old briefs, and past events go too while a conversation is open", () => {
  const { server, ada, sam } = createPair();
  server.connectBackground(ada);
  const conversationId = server.openConversation(ada, sam);
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  const report = { note: "They ask when.", nextStep: "Answer." };
  const ask = () =>
    server.run(ada, "background", "finishTurn", {
      code,
      outcome: "needs_owner",
      question: "When suits you?",
      ...report,
    });
  ask();
  const guardAnswer = server.tryLockedTool(ada, code);
  server.run(ada, "background", "openTurn", { code, guardAnswer, ownerAnswer: "Friday." });
  server.run(ada, "background", "finishTurn", {
    code,
    outcome: "done",
    ...report,
    action: {
      kind: "reminder",
      title: "Dinner",
      startsAt: new Date(server.context.now + DAY_MS).toISOString().replace(".000", ""),
      timeZone: "America/New_York",
    },
  });
  const change = { conversationId, goal: "Also pick a film." };
  const { id: briefId } = server.run(sam, "chat", "proposeBrief", change);
  server.run(sam, "page", "approveBrief", { briefId });
  const count = (/** @type {string} */ table) =>
    server.sql.exec(`SELECT 1 FROM ${table}`).toArray().length;
  const countAll = () => ["questions", "reports", "agreed_actions", "briefs"].map(count);
  server.passTime(180 * DAY_MS - 1);
  tidyUp(server.context);
  assert.deepEqual(countAll(), [1, 1, 1, 3]);
  const read = () => server.run(ada, "page", "readConversation", { conversationId });
  assert.equal(read().note, "They ask when.");
  server.passTime(1);
  tidyUp(server.context);
  assert.deepEqual(countAll(), [0, 0, 0, 2]);
  assert.deepEqual([read().note, read().nextStep, read().status], ["", "", "open"]);
});

test("a question nobody answered for 180 days goes, and leaves no dead end", () => {
  const { server, ada, sam, passDays } = createPair();
  finishSetup(server, ada);
  const conversationId = server.openConversation(ada, sam);
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  server.run(ada, "background", "finishTurn", {
    code,
    outcome: "needs_owner",
    question: "When suits you?",
    note: "They ask when.",
    nextStep: "Answer.",
  });
  const read = () => server.run(ada, "page", "readConversation", { conversationId });
  passDays(179);
  assert.equal(read().state, "question");
  passDays(1);
  assert.deepEqual([read().state, read().question, read().note], ["quiet", null, ""]);
});

test("a report from the version before this one, which kept no time for it, goes later", () => {
  const { server, ada, start, passDays } = createPair();
  const conversationId = start();
  server.sql.exec("UPDATE participants SET note = 'x', next_step = 'x' WHERE person_id = ?", ada);
  const readNote = () =>
    server.sql.exec("SELECT note FROM participants WHERE person_id = ?", ada).toArray()[0].note;
  passDays(0);
  passDays(179);
  assert.equal(readNote(), "x");
  passDays(1);
  assert.equal(readNote(), "");
  assert.equal(server.run(ada, "page", "readConversation", { conversationId }).status, "open");
});

test("a Claude can't keep a conversation open with proposals nobody approves", () => {
  const { server, ada, sam, passDays } = createPair();
  const week = { days: 7 };
  const conversationId = server.openConversation(ada, sam, {
    starterBrief: week,
    friendBrief: week,
  });
  const propose = () =>
    server.run(ada, "chat", "proposeBrief", { conversationId, goal: "Go on.", days: 30 });
  passDays(9);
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
