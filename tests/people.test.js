import test from "node:test";
import assert from "node:assert/strict";
import { GUARD_REFUSAL } from "../worker/src/core/guard.js";
import { holdTask } from "../worker/src/core/holds.js";
import { tidyUp } from "../worker/src/core/housekeeping.js";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import {
  acceptPrivacy,
  ensureHost,
  findPersonBySignIn,
  readHostName,
} from "../worker/src/core/people.js";
import { saveTaskStatus } from "../worker/src/core/task-status.js";
import { endWebSession, findWebSession, startWebSession } from "../worker/src/core/web-sessions.js";
import { runOperation } from "../worker/src/operations.js";
import { createTestServer } from "./test-server.js";

test("a stranger who signs in is nobody here", () => {
  const { context } = createTestServer();
  assert.equal(findPersonBySignIn(context, "github:999"), null);
});

test("an invited person can do nothing until they accept who can see their messages", () => {
  const server = createTestServer();
  server.run(server.ada, "page", "invitePerson", {
    name: "Sam",
    signInId: "github:2",
    username: "sam",
  });
  const sam = findPersonBySignIn(server.context, "github:2");
  assert.ok(sam);
  assert.equal(server.refuse(sam.id, "chat", "readOverview"), "not_a_member");
  assert.deepEqual(server.run(server.ada, "chat", "readOverview").people, []);
  acceptPrivacy(server.context, { personId: sam.id, via: "page" });
  assert.deepEqual(server.run(server.ada, "chat", "readOverview").people, [
    { id: sam.id, name: "Sam" },
  ]);
});

test("people see the host and those they have talked with, and nobody else", () => {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  const eve = server.invite("Eve", "github:3");
  const listNames = (/** @type {string} */ personId) =>
    server.run(personId, "chat", "readOverview").people.map(({ name }) => name);
  assert.deepEqual(listNames(ada), ["Eve", "Sam"]);
  assert.deepEqual(listNames(sam), ["Ada"]);
  const draft = { topic: "Dinner", goal: "Agree on a time." };
  assert.equal(
    server.refuse(sam, "chat", "proposeBrief", { ...draft, friendId: eve }),
    "unknown_friend",
  );

  const brief = server.run(sam, "chat", "proposeBrief", {
    ...draft,
    friendAccount: { signInId: "github:3", username: "eve-now" },
  });
  assert.deepEqual(brief.friends, [{ name: "Eve", username: "eve-now" }]);
  assert.deepEqual(listNames(eve), ["Ada"], "a draft shows its writer to nobody");
  server.run(sam, "page", "approveBrief", { briefId: brief.id });
  assert.deepEqual(listNames(eve), ["Ada", "Sam"]);
  assert.deepEqual(listNames(sam), ["Ada", "Eve"]);
});

test("an account finds only someone else who has joined, and every miss looks the same", () => {
  const server = createTestServer();
  const sam = server.invite("Sam", "github:2");
  const gone = server.invite("Gone", "github:4");
  server.run(server.ada, "page", "removePerson", { personId: gone });
  server.run(server.ada, "page", "invitePerson", {
    name: "Late",
    signInId: "github:5",
    username: "late",
  });
  // Nobody, someone removed, someone who hasn't joined, and Sam. Each brings a name Ada once had.
  const answers = [9, 4, 5, 2].map((id) =>
    runOperation(server.context, { personId: sam, via: "chat" }, "proposeBrief", {
      friendAccount: { signInId: `github:${id}`, username: "Ada" },
      topic: "Dinner",
      goal: "Agree on a time.",
    }),
  );
  for (const answer of answers) {
    assert.equal(!answer.isAllowed && answer.code, "unknown_friend");
    assert.deepEqual(answer, answers[0]);
  }
});

test("nobody can look up more than a few GitHub usernames a day", () => {
  const server = createTestServer();
  const sam = server.invite("Sam", "github:2");
  for (let count = 0; count < LIMITS.friendLookupsPerPersonPerDay; count++) {
    server.run(sam, "chat", "countFriendLookup");
  }
  assert.equal(server.refuse(sam, "chat", "countFriendLookup"), "too_many_lookups");
  server.run(server.ada, "chat", "countFriendLookup");
  server.passTime(DAY_MS);
  server.run(sam, "chat", "countFriendLookup");
});

test("only the host can invite, remove, list everyone, or switch the server off", () => {
  const server = createTestServer();
  const sam = server.invite("Sam", "github:2");
  const attempts = /** @type {const} */ ([
    ["invitePerson", { name: "Eve", signInId: "github:3" }],
    ["removePerson", { personId: server.ada }],
    ["listEveryone", undefined],
    ["setServerPaused", { isPaused: true }],
  ]);
  for (const [name, input] of attempts) {
    assert.equal(server.refuse(sam, "page", name, input), "host_only", name);
    assert.equal(server.refuse(server.ada, "chat", name, input), "not_allowed", name);
  }
});

test("removing someone cuts them off at once and ends their conversations", () => {
  const server = createTestServer();
  const sam = server.invite("Sam", "github:2");
  server.connectBackground(sam);
  const conversationId = server.openConversation(server.ada, sam);
  const session = startWebSession(server.context, sam);
  server.run(server.ada, "chat", "sendMessage", { conversationId, text: "Hello" });
  const [{ code }] = server.wake();

  server.run(server.ada, "page", "removePerson", { personId: sam });
  assert.equal(server.refuse(sam, "chat", "readOverview"), "not_a_member");
  assert.equal(
    server.refuse(sam, "background", "openTurn", { code, guardAnswer: GUARD_REFUSAL }),
    "not_a_member",
  );
  assert.equal(findWebSession(server.context, session), null);
  assert.equal(findPersonBySignIn(server.context, "github:2"), null);
  assert.deepEqual(server.sql.exec("SELECT * FROM wake_settings").toArray(), []);
  assert.deepEqual(server.run(server.ada, "chat", "readOverview").people, []);
  assert.equal(
    server.refuse(server.ada, "chat", "sendMessage", { conversationId, text: "Still there?" }),
    "conversation_over",
  );
});

test("text nobody approved goes when someone is removed, on both sides", () => {
  const server = createTestServer();
  const sam = server.invite("Sam", "github:2");
  const conversationId = server.openConversation(server.ada, sam);
  for (const person of [server.ada, sam]) {
    const { requestId } = server.run(person, "page", "offerShare", { conversationId });
    const { code } = server.run(person, "page", "makeShareCode", { requestId, wanted: "" });
    server.run(person, "chat", "proposeShare", { code, text: "A draft." });
  }
  server.run(server.ada, "page", "removePerson", { personId: sam });
  assert.deepEqual(server.run(server.ada, "page", "readOverview").waitingShares, []);
  for (const table of ["shares", "share_requests"]) {
    assert.deepEqual(server.sql.exec(`SELECT * FROM ${table}`).toArray(), [], table);
  }
});

test("someone removed can be invited again, and must accept the notice again", () => {
  const server = createTestServer();
  const sam = server.invite("Sam", "github:2");
  server.run(server.ada, "page", "removePerson", { personId: sam });
  server.run(server.ada, "page", "invitePerson", {
    name: "Sam",
    signInId: "github:2",
    username: "sam",
  });
  assert.equal(server.refuse(sam, "chat", "readOverview"), "not_a_member");
});

test("removing someone deletes their connections, keys, and sign-ins at once", () => {
  const server = createTestServer();
  const sam = server.invite("Sam", "github:2");
  server.connectBackground(sam);
  server.run(sam, "page", "saveConnection", { door: "chat" });
  startWebSession(server.context, sam);
  saveTaskStatus(server.context, sam, "works");
  holdTask(server.context, sam, "resting");
  const tables = [...["web_sessions", "connections", "wake_settings", "task_status", "task_holds"]];
  const listFilled = () =>
    tables.filter(
      (table) =>
        server.sql.exec(`SELECT 1 FROM ${table} WHERE person_id = ?`, sam).toArray().length > 0,
    );
  assert.deepEqual(listFilled(), tables);
  server.run(server.ada, "page", "removePerson", { personId: sam });
  assert.deepEqual(listFilled(), []);
});

test("someone removed is forgotten once their last conversation is gone", () => {
  const server = createTestServer();
  const sam = server.invite("Sam", "github:2");
  const eve = server.invite("Eve", "github:3");
  server.openConversation(server.ada, sam);
  for (const personId of [sam, eve]) {
    server.run(server.ada, "page", "removePerson", { personId });
  }
  const listNames = () =>
    server.run(server.ada, "page", "listEveryone").map(({ name, username }) => [name, username]);
  tidyUp(server.context);
  assert.deepEqual(listNames(), [
    ["Ada", null],
    ["Sam", "Sam"],
  ]);
  server.passTime(LIMITS.defaultConversationLifeDays * DAY_MS);
  tidyUp(server.context);
  assert.deepEqual(listNames(), [["Ada", null]]);
  assert.deepEqual(server.sql.exec("SELECT * FROM usernames").toArray(), []);
});

test("two people can't share a name, which could pass one off as the other", () => {
  const server = createTestServer();
  server.invite("Sam", "github:2");
  const copy = { name: "SAM", signInId: "github:3", username: "sam" };
  assert.equal(server.refuse(server.ada, "page", "invitePerson", copy), "name_taken");
});

test("the host can't be removed, and changing the setting moves the role", () => {
  const server = createTestServer();
  const host = { personId: server.ada };
  assert.equal(server.refuse(server.ada, "page", "removePerson", host), "host_stays");
  ensureHost(server.context, { signInId: "github:9", name: "Grace" });
  assert.equal(server.refuse(server.ada, "page", "listEveryone"), "host_only");
  assert.equal(findPersonBySignIn(server.context, "github:9")?.isHost, true);
});

test("the host's off switch stops sending and wake-ups for everyone, and lets go cleanly", () => {
  const server = createTestServer();
  const sam = server.invite("Sam", "github:2");
  server.connectBackground(server.ada);
  const conversationId = server.openConversation(server.ada, sam);
  server.run(server.ada, "page", "setServerPaused", { isPaused: true });
  assert.deepEqual(server.wake(), []);
  const message = { conversationId, text: "Hello" };
  assert.equal(server.refuse(sam, "chat", "sendMessage", message), "server_paused");
  server.run(server.ada, "page", "setServerPaused", { isPaused: false });
  assert.equal(server.wake().length, 1);
  server.run(sam, "chat", "sendMessage", message);
});

test("a person's own off switch works from a chat, but only a page turns it back", () => {
  const server = createTestServer();
  const sam = server.invite("Sam", "github:2");
  server.connectBackground(sam);
  const conversationId = server.openConversation(sam, server.ada);
  const [{ code }] = server.wake();
  server.run(sam, "chat", "pause");
  assert.equal(
    server.refuse(sam, "background", "openTurn", { code, guardAnswer: GUARD_REFUSAL }),
    "paused",
  );
  const message = { conversationId, text: "Hello" };
  assert.equal(server.refuse(sam, "chat", "sendMessage", message), "paused");
  assert.equal(server.refuse(sam, "chat", "unpause"), "not_allowed");
  server.run(server.ada, "chat", "sendMessage", { conversationId, text: "Hi Sam" });
  assert.deepEqual(server.wake(), []);
  server.run(sam, "page", "unpause");
  assert.equal(server.wake().length, 1);
});

test("a web session ends on time or on sign-out, and is kept only as a hash", () => {
  const server = createTestServer();
  const token = startWebSession(server.context, server.ada);
  assert.equal(findWebSession(server.context, token)?.name, "Ada");
  assert.doesNotMatch(
    JSON.stringify(server.sql.exec("SELECT * FROM web_sessions").toArray()),
    new RegExp(token),
  );
  endWebSession(server.context, token);
  assert.equal(findWebSession(server.context, token), null);
  const second = startWebSession(server.context, server.ada);
  server.passTime(LIMITS.webSessionMs);
  assert.equal(findWebSession(server.context, second), null);
});

test("the host can be renamed in the settings, but not to a friend's name", () => {
  const server = createTestServer();
  server.invite("Sam", "github:2");
  ensureHost(server.context, { signInId: "github:1", name: "Ada L" });
  assert.equal(readHostName(server.context), "Ada L");
  ensureHost(server.context, { signInId: "github:1", name: "Sam" });
  assert.equal(readHostName(server.context), "Ada L");
});

test("the host role can move to an account whose name is taken", () => {
  const server = createTestServer();
  ensureHost(server.context, { signInId: "github:9", name: "Ada" });
  assert.equal(readHostName(server.context), "Ada (host)");
  ensureHost(server.context, { signInId: "github:10", name: "Ada" });
  ensureHost(server.context, { signInId: "github:9", name: "Ada" });
  ensureHost(server.context, { signInId: "github:10", name: "Ada" });
  assert.match(readHostName(server.context), /^Ada \([\da-f]{8}\)$/);
});
