import test from "node:test";
import assert from "node:assert/strict";
import { LIMITS } from "../worker/src/core/limits.js";
import { tidyUp } from "../worker/src/core/housekeeping.js";
import { createTestServer } from "./test-server.js";
import { createTestWebsite } from "./test-website.js";

function createPair() {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  return { server, ada, sam, conversationId: server.openConversation(ada, sam) };
}

/**
 * A chat's first try, which has to wait for a yes.
 * @param {ReturnType<typeof createTestServer>} server
 * @param {string} personId
 * @param {string} conversationId
 * @param {string} [text]
 */
function ask(server, personId, conversationId, text = "Is Thursday free?") {
  const answer = server.run(personId, "chat", "sendFromChat", { conversationId, text });
  if (answer.isSent) assert.fail("It was sent without a yes.");
  return answer;
}

/** @param {ReturnType<typeof createTestServer>} server */
const listTexts = (server, /** @type {string} */ personId, /** @type {string} */ conversationId) =>
  server
    .run(personId, "page", "readConversation", { conversationId })
    .messages.map(({ text }) => text);

test("a chat's first message waits for a yes, which sends it and lets that chat go on", () => {
  const { server, ada, sam, conversationId } = createPair();
  const { requestId, pass } = ask(server, ada, conversationId);
  const next = { conversationId, text: "Or Friday?", pass };
  assert.deepEqual(listTexts(server, sam, conversationId), []);
  assert.equal(server.refuse(ada, "chat", "sendFromChat", next), "chat_not_approved");

  server.run(ada, "page", "approveChat", { requestId });
  assert.deepEqual(listTexts(server, sam, conversationId), ["Is Thursday free?"]);
  assert.equal(server.run(ada, "chat", "sendFromChat", next).isSent, true);
  assert.deepEqual(listTexts(server, sam, conversationId), ["Is Thursday free?", "Or Friday?"]);
  const { messages } = server.run(ada, "page", "readConversation", { conversationId });
  assert.deepEqual(
    messages.map(({ via }) => via),
    ["chat", "chat"],
  );
});

test("a yes to one chat covers no other chat, conversation, or person", () => {
  const { server, ada, sam, conversationId } = createPair();
  const other = server.openConversation(ada, sam);
  const { requestId, pass } = ask(server, ada, conversationId);
  server.run(ada, "page", "approveChat", { requestId });

  const second = ask(server, ada, conversationId, "From another chat");
  assert.notEqual(second.pass, pass);
  const text = "Hello";
  for (const [personId, input] of /** @type {const} */ ([
    [ada, { conversationId, text, pass: "guess" }],
    [ada, { conversationId, text, pass: "" }],
    [ada, { conversationId: other, text, pass }],
    [sam, { conversationId, text, pass }],
  ])) {
    assert.equal(server.refuse(personId, "chat", "sendFromChat", input), "bad_pass");
  }
  assert.deepEqual(listTexts(server, sam, conversationId), ["Is Thursday free?"]);
});

test("no chat can approve a chat, change the setting, or send around it", () => {
  const { server, ada, sam, conversationId } = createPair();
  const { requestId } = ask(server, ada, conversationId);
  for (const via of /** @type {const} */ (["chat", "background"])) {
    for (const [name, input] of /** @type {const} */ ([
      ["approveChat", { requestId }],
      ["declineChat", { requestId }],
      ["readChatRequest", { requestId }],
      ["readChats", { conversationId }],
      ["setChatApproval", { isOn: false }],
      ["sendMessage", { conversationId, text: "Hi" }],
    ])) {
      assert.equal(server.refuse(ada, via, name, input), "not_allowed", `${via} ${name}`);
    }
  }
  for (const name of /** @type {const} */ (["approveChat", "declineChat", "readChatRequest"])) {
    assert.equal(server.refuse(sam, "page", name, { requestId }), "not_found", name);
  }
});

test("the pass is in no other answer, and stored only as a hash", () => {
  const { server, ada, conversationId } = createPair();
  const { requestId, pass } = ask(server, ada, conversationId);
  const look = () =>
    JSON.stringify([
      server.run(ada, "chat", "readOverview"),
      server.run(ada, "chat", "readConversation", { conversationId }),
      server.run(ada, "page", "readChats", { conversationId }),
      server.sql.exec("SELECT * FROM chat_passes").toArray(),
      server.sql.exec("SELECT * FROM log").toArray(),
    ]);
  assert.ok(!look().includes(pass));
  assert.ok(!look().includes("Is Thursday free?"), "the waiting message is stored encrypted");
  server.run(ada, "page", "approveChat", { requestId });
  assert.ok(!look().includes(pass));
  assert.equal(
    server.sql.exec("SELECT first_message FROM chat_passes").toArray()[0].first_message,
    "",
  );
});

test("a no, a day without an answer, and a second answer all send nothing", () => {
  const { server, ada, sam, conversationId } = createPair();
  const declined = ask(server, ada, conversationId);
  server.run(ada, "page", "declineChat", { requestId: declined.requestId });
  const late = ask(server, ada, conversationId);
  server.passTime(LIMITS.chatRequestMs);
  for (const { requestId, pass } of [declined, late]) {
    assert.equal(server.refuse(ada, "page", "approveChat", { requestId }), "not_found");
    const input = { conversationId, text: "Hi", pass };
    assert.equal(server.refuse(ada, "chat", "sendFromChat", input), "bad_pass");
  }
  tidyUp(server.context);
  assert.deepEqual(server.sql.exec("SELECT * FROM chat_passes").toArray(), []);

  const { requestId } = ask(server, ada, conversationId, "Once");
  server.run(ada, "page", "approveChat", { requestId });
  assert.equal(server.refuse(ada, "page", "approveChat", { requestId }), "not_found");
  assert.deepEqual(listTexts(server, sam, conversationId), ["Once"]);
});

test("an approved chat stops with the conversation, by hand, and when Claude is disconnected", () => {
  const { server, ada, sam, conversationId } = createPair();
  const approve = () => {
    const { requestId, pass } = ask(server, ada, conversationId);
    server.run(ada, "page", "approveChat", { requestId });
    server.passTime(LIMITS.repeatedMessageMs);
    return { conversationId, text: "Still there?", pass };
  };
  const stopped = approve();
  server.run(ada, "page", "stopChats", { conversationId });
  assert.equal(server.refuse(ada, "chat", "sendFromChat", stopped), "bad_pass");

  const disconnected = approve();
  server.run(ada, "page", "forgetConnections");
  assert.equal(server.refuse(ada, "chat", "sendFromChat", disconnected), "bad_pass");

  const ended = approve();
  server.run(sam, "page", "stopConversation", { conversationId });
  assert.equal(server.refuse(ada, "chat", "sendFromChat", ended), "conversation_over");
  server.run(ada, "page", "stopConversation", { conversationId });
  assert.deepEqual(server.sql.exec("SELECT * FROM chat_passes").toArray(), []);
});

test("removing someone deletes the passes and waiting messages on both sides", () => {
  const { server, ada, sam, conversationId } = createPair();
  ask(server, ada, conversationId);
  ask(server, sam, conversationId);
  server.run(ada, "page", "removePerson", { personId: sam });
  assert.deepEqual(server.sql.exec("SELECT * FROM chat_passes").toArray(), []);
});

test("nobody is asked for a yes that couldn't send anything", () => {
  const { server, ada, conversationId } = createPair();
  const { requestId, pass } = ask(server, ada, conversationId);
  server.run(ada, "page", "pause");
  const input = { conversationId, text: "Hello" };
  assert.equal(server.refuse(ada, "chat", "sendFromChat", input), "paused");
  assert.equal(server.refuse(ada, "page", "approveChat", { requestId }), "paused");
  server.run(ada, "page", "unpause");
  assert.equal(
    server.refuse(ada, "chat", "sendFromChat", { ...input, pass }),
    "chat_not_approved",
    "the refused yes changed nothing",
  );
  for (let count = 1; count < LIMITS.maxChatRequests; count += 1) ask(server, ada, conversationId);
  assert.equal(server.refuse(ada, "chat", "sendFromChat", input), "too_many_chat_requests");
});

test("each person can turn chat approval off, for their own chats only", () => {
  const { server, ada, sam, conversationId } = createPair();
  const { requestId, pass } = ask(server, ada, conversationId);
  server.run(ada, "page", "approveChat", { requestId });
  server.run(ada, "page", "setChatApproval", { isOn: false });
  const sent = server.run(ada, "chat", "sendFromChat", { conversationId, text: "Hello" });
  assert.equal(sent.isSent, true);
  ask(server, sam, conversationId);
  server.run(ada, "page", "setChatApproval", { isOn: true });
  ask(server, ada, conversationId);
  const old = { conversationId, text: "Me again", pass };
  assert.equal(server.refuse(ada, "chat", "sendFromChat", old), "bad_pass");
});

test("the website shows what a chat wants to send, without scripts, and has the setting", async () => {
  const { server, browse, submit, ada, join } = createTestWebsite();
  const sam = join("Sam", "github:2");
  const conversationId = server.openConversation(ada.personId, sam.personId);
  const read = async (/** @type {string} */ path) => (await browse(ada, path)).text();
  const conversationPath = `/conversations/${conversationId}`;
  assert.doesNotMatch(await read(conversationPath), /Your chats/);

  const { requestId, pass } = ask(server, ada.personId, conversationId, "Is <b>Thursday</b> free?");
  const path = `/chats/${requestId}`;
  assert.ok((await read(conversationPath)).includes(`href="${path}"`));
  const response = await browse(ada, path);
  assert.doesNotMatch(response.headers.get("Content-Security-Policy") ?? "", /script-src/);
  const page = await response.text();
  assert.match(page, /Is &lt;b&gt;Thursday&lt;\/b&gt; free\?/);
  assert.match(page, /Sam[^]*Dinner this week/);
  assert.ok(!page.includes(pass));
  assert.equal((await browse(sam, path)).status, 404);

  const approved = await submit(ada, "/do/approve-chat", { requestId });
  assert.equal(approved.headers.get("Location"), conversationPath);
  assert.match(await read(conversationPath), /1 chat can send messages here/);
  await submit(ada, "/do/stop-chats", { conversationId });
  assert.doesNotMatch(await read(conversationPath), /Your chats/);
  const declined = ask(server, ada.personId, conversationId, "No?");
  await submit(ada, "/do/decline-chat", { requestId: declined.requestId });
  assert.doesNotMatch(await read(conversationPath), /Your chats|No\?/);

  assert.match(await read("/settings"), /This is on\.[^]*Turn off chat approval/);
  await submit(ada, "/do/turn-off-chat-approval", {});
  assert.match(await read("/settings"), /This is off\.[^]*Turn on chat approval/);
  assert.match(await (await browse(sam, "/settings")).text(), /This is on\./);
  await submit(ada, "/do/turn-on-chat-approval", {});
  assert.match(await read("/settings"), /This is on\./);
});
