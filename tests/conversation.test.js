import test from "node:test";
import assert from "node:assert/strict";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { tidyUp } from "../worker/src/core/housekeeping.js";
import { createTestServer } from "./test-server.js";

function createPair() {
  const server = createTestServer();
  return { server, ada: server.ada, sam: server.invite("Sam", "github:2") };
}

test("two people hold a conversation under a brief each of them approved", () => {
  const { server, ada, sam } = createPair();
  const conversationId = server.openConversation(ada, sam);
  server.run(ada, "chat", "sendMessage", { conversationId, text: "Is Thursday free?" });
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Thursday works." });

  const seen = server.run(ada, "chat", "readConversation", { conversationId });
  assert.deepEqual(
    seen.messages.map(({ senderName, isFromYou, text }) => ({ senderName, isFromYou, text })),
    [
      { senderName: "Ada", isFromYou: true, text: "Is Thursday free?" },
      { senderName: "Sam", isFromYou: false, text: "Thursday works." },
    ],
  );
  assert.equal(seen.brief?.messagesUsed, 2);
});

test("nothing can be sent until both people approve", () => {
  const { server, ada, sam } = createPair();
  const brief = server.run(ada, "chat", "proposeBrief", {
    friendId: sam,
    topic: "Dinner",
    goal: "Agree on a time.",
  });
  const message = { conversationId: brief.conversationId, text: "Hello" };
  assert.equal(server.refuse(ada, "chat", "sendMessage", message), "not_approved");
  assert.equal(server.refuse(sam, "chat", "sendMessage", message), "not_found");

  server.run(ada, "page", "approveBrief", { briefId: brief.id });
  assert.equal(server.refuse(ada, "chat", "sendMessage", message), "not_approved");
  assert.equal(server.refuse(sam, "chat", "sendMessage", message), "not_approved");
});

test("a draft stays private to its writer, and an invitation shows only the topic", () => {
  const { server, ada, sam } = createPair();
  const { id, conversationId } = server.run(ada, "chat", "proposeBrief", {
    friendId: sam,
    topic: "Dinner",
    goal: "Get Sam to pick somewhere cheap.",
  });
  assert.deepEqual(server.run(sam, "chat", "readOverview").conversations, []);
  assert.equal(server.refuse(sam, "chat", "readConversation", { conversationId }), "not_found");

  server.run(ada, "page", "approveBrief", { briefId: id });
  const seen = server.run(sam, "chat", "readConversation", { conversationId });
  assert.equal(seen.topic, "Dinner");
  assert.equal(seen.brief, null);
  assert.doesNotMatch(JSON.stringify(seen), /cheap/);
  assert.equal(server.refuse(sam, "chat", "readBrief", { briefId: id }), "not_found");
  assert.equal(server.refuse(sam, "page", "approveBrief", { briefId: id }), "not_found");
});

/**
 * A draft from one person to another, which its writer hasn't approved.
 * @param {ReturnType<typeof createPair>} pair
 * @param {string} from
 * @param {string} to
 */
function createDraft({ server }, from, to) {
  const draft = { friendId: to, topic: "A surprise party", goal: "Agree on a time." };
  const { conversationId } = server.run(from, "chat", "proposeBrief", draft);
  const isShownTo = (/** @type {string} */ personId) =>
    server.run(personId, "page", "readOverview").conversations.length > 0;
  return { conversationId, isShownTo };
}

test("a draft that is ended is gone, and never shown to the other person", () => {
  const pair = createPair();
  const { server, ada, sam } = pair;
  const { conversationId, isShownTo } = createDraft(pair, sam, ada);
  assert.deepEqual(server.run(sam, "page", "stopConversation", { conversationId }), {
    isDeleted: true,
  });
  assert.deepEqual([isShownTo(ada), isShownTo(sam)], [false, false]);
  assert.equal(server.refuse(ada, "page", "readConversation", { conversationId }), "not_found");
  assert.ok(server.listActions().includes("stop_conversation"));
});

test("removing someone deletes the drafts they wrote, and those written to them", () => {
  for (const isFromSam of [true, false]) {
    const pair = createPair();
    const { server, ada, sam } = pair;
    const { isShownTo } = isFromSam ? createDraft(pair, sam, ada) : createDraft(pair, ada, sam);
    server.run(ada, "page", "removePerson", { personId: sam });
    assert.equal(isShownTo(ada), false);
  }
});

test("a draft that an earlier version ended is deleted, but not an invitation turned down", () => {
  const pair = createPair();
  const { server, ada, sam } = pair;
  const { conversationId, isShownTo } = createDraft(pair, sam, ada);
  server.sql.exec(
    "UPDATE conversations SET status = 'ended', ended_at = ? WHERE id = ?",
    server.context.now,
    conversationId,
  );
  assert.equal(isShownTo(ada), true);
  tidyUp(server.context);
  assert.equal(isShownTo(ada), false);

  const invitation = server.run(sam, "chat", "proposeBrief", {
    friendId: ada,
    topic: "Dinner",
    goal: "Agree on a time.",
  });
  server.run(sam, "page", "approveBrief", { briefId: invitation.id });
  server.run(ada, "page", "stopConversation", { conversationId: invitation.conversationId });
  tidyUp(server.context);
  assert.deepEqual([isShownTo(ada), isShownTo(sam)], [true, true]);
});

test("only a person's own answer approves a brief", () => {
  const { server, ada, sam } = createPair();
  const { id } = server.run(ada, "chat", "proposeBrief", {
    friendId: sam,
    topic: "Dinner",
    goal: "Agree on a time.",
  });
  assert.equal(server.refuse(ada, "chat", "approveBrief", { briefId: id }), "not_allowed");
  assert.equal(server.refuse(ada, "background", "approveBrief", { briefId: id }), "not_allowed");
  assert.equal(server.refuse(ada, "background", "proposeBrief", {}), "not_allowed");
  assert.equal(server.run(ada, "page", "readBrief", { briefId: id }).status, "proposed");
});

test("an approved brief never changes; a wider one needs its own yes", () => {
  const { server, ada, sam } = createPair();
  const conversationId = server.openConversation(ada, sam, { starterBrief: { messageLimit: 1 } });
  server.run(ada, "chat", "sendMessage", { conversationId, text: "One" });
  const wider = server.run(ada, "chat", "proposeBrief", {
    conversationId,
    goal: "Keep going.",
    messageLimit: 50,
  });
  const next = { conversationId, text: "Two" };
  assert.equal(server.refuse(ada, "chat", "sendMessage", next), "message_limit");
  server.run(ada, "page", "approveBrief", { briefId: wider.id });
  server.run(ada, "chat", "sendMessage", next);
  assert.equal(
    server.refuse(ada, "page", "approveBrief", { briefId: wider.id }),
    "already_decided",
  );
});

test("messages from both sides count toward each brief's limit", () => {
  const { server, ada, sam } = createPair();
  const conversationId = server.openConversation(ada, sam, { friendBrief: { messageLimit: 3 } });
  for (const [person, text] of [
    [ada, "1"],
    [sam, "2"],
    [ada, "3"],
  ]) {
    server.run(person, "chat", "sendMessage", { conversationId, text });
  }
  for (const person of [ada, sam]) {
    const message = { conversationId, text: "4" };
    assert.equal(server.refuse(person, "chat", "sendMessage", message), "message_limit");
  }
});

test("sending stops the moment either brief's end date passes", () => {
  const { server, ada, sam } = createPair();
  const conversationId = server.openConversation(ada, sam, { friendBrief: { days: 1 } });
  server.passTime(DAY_MS);
  const message = { conversationId, text: "Hello" };
  assert.equal(server.refuse(ada, "chat", "sendMessage", message), "brief_ended");
  assert.equal(server.refuse(sam, "chat", "sendMessage", message), "brief_ended");
});

test("a brief can be renewed for a few days after it ends, and then the conversation is over", () => {
  const { server, ada, sam } = createPair();
  const week = { days: 7 };
  const briefs = { starterBrief: week, friendBrief: week };
  const conversationId = server.openConversation(ada, sam, briefs);
  server.passTime(8 * DAY_MS);
  tidyUp(server.context);
  for (const person of [ada, sam]) {
    const again = { conversationId, goal: "Again.", ...week };
    const { id } = server.run(person, "chat", "proposeBrief", again);
    server.run(person, "page", "approveBrief", { briefId: id });
  }
  server.run(ada, "chat", "sendMessage", { conversationId, text: "Back again" });

  server.passTime(7 * DAY_MS + LIMITS.renewalGraceMs);
  tidyUp(server.context);
  const late = { conversationId, goal: "Once more." };
  assert.equal(server.refuse(ada, "chat", "proposeBrief", late), "conversation_over");
});

test("a brief has no limit and no end unless its owner asks for one", () => {
  const { server, ada, sam } = createPair();
  const conversationId = server.openConversation(ada, sam);
  for (let count = 0; count < 2 * LIMITS.maxMessagesPerBrief; count += 1) {
    server.run(ada, "chat", "sendMessage", { conversationId, text: `Message ${count}` });
    server.passTime(60_000);
  }
  server.passTime(1000 * DAY_MS);
  tidyUp(server.context);
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Still here" });
});

test("an invitation nobody answers ends after 30 days", () => {
  const { server, ada, sam } = createPair();
  const draft = { friendId: sam, topic: "Dinner", goal: "Agree on a time." };
  const { id, conversationId } = server.run(ada, "chat", "proposeBrief", draft);
  server.run(ada, "page", "approveBrief", { briefId: id });
  const readStatus = () => server.run(ada, "page", "readConversation", { conversationId }).status;
  server.passTime(30 * DAY_MS - 1);
  tidyUp(server.context);
  assert.equal(readStatus(), "invited");
  server.passTime(1);
  tidyUp(server.context);
  assert.equal(readStatus(), "ended");
});

test("a brief whose end date has passed can't be approved", () => {
  const { server, ada, sam } = createPair();
  const { id } = server.run(ada, "chat", "proposeBrief", {
    friendId: sam,
    topic: "Dinner",
    goal: "Agree on a time.",
    days: 1,
  });
  server.passTime(DAY_MS);
  assert.equal(server.refuse(ada, "page", "approveBrief", { briefId: id }), "brief_ended");
});

test("brief limits can't be set past the server's own", () => {
  const { server, ada, sam } = createPair();
  const draft = { friendId: sam, topic: "Dinner", goal: "Agree." };
  for (const tooMuch of [
    { messageLimit: LIMITS.maxMessagesPerBrief + 1 },
    { messageLimit: 0 },
    { messageLimit: 1.5 },
    { days: LIMITS.maxBriefDays + 1 },
    { days: -1 },
  ]) {
    const code = server.refuse(ada, "chat", "proposeBrief", { ...draft, ...tooMuch });
    assert.equal(code, "bad_number", JSON.stringify(tooMuch));
  }
  assert.deepEqual(server.run(ada, "chat", "readOverview").conversations, []);
});

test("someone outside a conversation can't see it, post in it, end it, or delete it", () => {
  const { server, ada, sam } = createPair();
  const eve = server.invite("Eve", "github:3");
  const conversationId = server.openConversation(ada, sam);
  const attempts = /** @type {const} */ ([
    ["chat", "readConversation", { conversationId }],
    ["chat", "sendMessage", { conversationId, text: "Hi" }],
    ["chat", "proposeBrief", { conversationId, goal: "Join in." }],
    ["chat", "stopConversation", { conversationId }],
    ["page", "deleteConversation", { conversationId }],
  ]);
  for (const [via, name, input] of attempts) {
    assert.equal(server.refuse(eve, via, name, input), "not_found", name);
  }
  assert.equal(
    server.refuse(eve, "chat", "readConversation", { conversationId: "made-up" }),
    "not_found",
  );
  assert.deepEqual(server.run(eve, "chat", "readOverview").conversations, []);
});

test("a message's sender is whoever signed in, whatever the request says", () => {
  const { server, ada, sam } = createPair();
  const conversationId = server.openConversation(ada, sam);
  const forged = { conversationId, text: "Hi", senderId: ada, personId: ada, via: "page" };
  server.run(sam, "chat", "sendMessage", forged);
  const { messages } = server.run(ada, "chat", "readConversation", { conversationId });
  assert.equal(messages[0].senderName, "Sam");
  assert.equal(messages[0].via, "chat");
});

test("a retried message is stored and counted once", () => {
  const { server, ada, sam } = createPair();
  const conversationId = server.openConversation(ada, sam);
  const message = { conversationId, text: "Is Thursday free?" };
  const first = server.run(ada, "chat", "sendMessage", message);
  assert.deepEqual(server.run(ada, "chat", "sendMessage", message), first);
  const seen = server.run(ada, "chat", "readConversation", { conversationId });
  assert.equal(seen.messages.length, 1);
  assert.equal(seen.brief?.messagesUsed, 1);

  server.passTime(LIMITS.repeatedMessageMs);
  server.run(ada, "chat", "sendMessage", message);
  assert.equal(server.run(ada, "chat", "readConversation", { conversationId }).messages.length, 2);
});

test("messages are plain, visible text of a limited size", () => {
  const { server, ada, sam } = createPair();
  const conversationId = server.openConversation(ada, sam);
  /** @param {unknown} text */
  const refuse = (text) => server.refuse(ada, "chat", "sendMessage", { conversationId, text });
  assert.equal(refuse("x".repeat(LIMITS.messageLength + 1)), "too_long");
  assert.equal(refuse("   "), "bad_text");
  assert.equal(refuse(undefined), "bad_text");
  assert.equal(refuse({ text: "Hi" }), "bad_text");
  const hidden = {
    "a Unicode tag": "\u{E0041}",
    "a zero-width space": "\u200B",
    "a direction override": "\u202E",
    "a null": "\0",
    "an escape": "\u001B[2J",
    "a rare variation selector": "\u{E0100}",
    "half a character": "\uD800",
    "an emoji joiner between letters": "\u200D",
    "an emoji style mark on its own": "\uFE0F",
    "a repeated emoji style mark": "\u2764\uFE0F\uFE0F",
    "a repeated emoji joiner": "\u{1F468}\u200D\u200D\u{1F469}",
    "a blank Braille pattern": "\u2800",
  };
  for (const [name, character] of Object.entries(hidden)) {
    assert.equal(refuse(`Hi${character} there`), "hidden_characters", name);
  }
  const emoji =
    "\u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u2764\uFE0F 1\uFE0F\u20E3 \u{1F44D}\u{1F3FD}";
  server.run(ada, "chat", "sendMessage", { conversationId, text: `Line one\nLine two ${emoji}` });
});

test("ending a conversation stops both sides at once", () => {
  const { server, ada, sam } = createPair();
  const conversationId = server.openConversation(ada, sam);
  server.run(sam, "chat", "stopConversation", { conversationId });
  for (const person of [ada, sam]) {
    const message = { conversationId, text: "Hello?" };
    assert.equal(server.refuse(person, "chat", "sendMessage", message), "conversation_over");
  }
  assert.equal(
    server.refuse(sam, "chat", "stopConversation", { conversationId }),
    "conversation_over",
  );
});

test("an invitation can be turned down", () => {
  const { server, ada, sam } = createPair();
  const brief = server.run(ada, "chat", "proposeBrief", {
    friendId: sam,
    topic: "Dinner",
    goal: "Agree on a time.",
  });
  server.run(ada, "page", "approveBrief", { briefId: brief.id });
  const { conversationId } = brief;
  server.run(sam, "chat", "stopConversation", { conversationId });
  assert.equal(server.run(ada, "chat", "readConversation", { conversationId }).status, "ended");
});

test("one person can't pile up unfinished conversations", () => {
  const { server, ada, sam } = createPair();
  const draft = { friendId: sam, topic: "Dinner", goal: "Agree." };
  for (let count = 0; count < LIMITS.maxOpenConversationsPerPerson; count += 1) {
    server.run(ada, "chat", "proposeBrief", draft);
  }
  assert.equal(server.refuse(ada, "chat", "proposeBrief", draft), "too_many_conversations");
});

test("deleting a conversation removes its words everywhere but keeps that it happened", () => {
  const { server, ada, sam } = createPair();
  const conversationId = server.openConversation(ada, sam);
  server.run(ada, "chat", "sendMessage", { conversationId, text: "A secret plan" });
  assert.equal(server.refuse(ada, "chat", "deleteConversation", { conversationId }), "not_allowed");
  server.run(sam, "page", "deleteConversation", { conversationId });
  assert.equal(server.refuse(ada, "chat", "readConversation", { conversationId }), "not_found");
  for (const table of ["messages", "briefs", "participants", "conversations"]) {
    assert.deepEqual(server.sql.exec(`SELECT * FROM ${table}`).toArray(), [], table);
  }
  assert.ok(server.listActions().includes("delete_conversation"));
});

test("the log says who did what and how, and never holds any words", () => {
  const { server, ada, sam } = createPair();
  const conversationId = server.openConversation(ada, sam);
  server.run(ada, "chat", "sendMessage", { conversationId, text: "A secret plan" });
  server.refuse(sam, "background", "sendMessage", { conversationId, text: "A secret plan" });
  const log = server.sql.exec("SELECT * FROM log ORDER BY number DESC LIMIT 2").toArray();
  assert.deepEqual(
    log.map(({ person_id, via, action }) => ({ person_id, via, action })),
    [
      { person_id: sam, via: "background", action: "refused_sendMessage_not_allowed" },
      { person_id: ada, via: "chat", action: "send_message" },
    ],
  );
  assert.equal(log[1].conversation_id, conversationId);
  assert.ok(log[1].brief_id);
  assert.doesNotMatch(
    JSON.stringify(server.sql.exec("SELECT * FROM log").toArray()),
    /secret|Dinner|Agree/,
  );
});
