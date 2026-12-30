import test from "node:test";
import assert from "node:assert/strict";
import { findNextDueTime, tidyUp } from "../worker/src/core/housekeeping.js";
import { DAY_MS, HOUR_MS, LIMITS } from "../worker/src/core/limits.js";
import { findSendLimit } from "../worker/src/core/send-limit.js";
import { createTestServer, finishSetup } from "./test-server.js";
import { createTestWebsite } from "./test-website.js";

const { messagesPerPersonPerHour: HOURLY, messagesPerPersonPerDay: DAILY } = LIMITS;

/** @param {ReturnType<typeof createTestServer>} [server] */
function createPair(server = createTestServer()) {
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  finishSetup(server, ada);
  finishSetup(server, sam);
  const conversationId = server.openConversation(ada, sam);
  let sent = 0;
  const send = (/** @type {string} */ id = conversationId, personId = ada) => {
    sent += 1;
    server.run(personId, "chat", "sendMessage", { conversationId: id, text: `Message ${sent}` });
  };
  const sendMany = (/** @type {number} */ count) => {
    for (let index = 0; index < count; index += 1) send();
  };
  const refuse = (/** @type {import("../worker/src/core/log.js").Via} */ via = "chat") =>
    server.refuse(ada, via, "sendMessage", { conversationId, text: "One too many" });
  const read = (/** @type {string} */ personId) =>
    server.run(personId, "page", "readConversation", { conversationId });
  return { server, ada, sam, conversationId, send, sendMany, refuse, read };
}

test("sending too fast pauses one person for the rest of the hour, and ends nothing", () => {
  const { server, ada, sam, conversationId, send, sendMany, refuse, read } = createPair();
  sendMany(HOURLY);
  assert.equal(refuse(), "sending_limit");
  assert.equal(refuse("page"), "sending_limit");
  assert.equal(read(ada).messages.at(-1)?.text, `Message ${HOURLY}`);
  assert.equal(read(ada).status, "open");
  send(conversationId, sam);
  server.passTime(HOUR_MS - 1);
  assert.equal(refuse(), "sending_limit");
  server.passTime(1);
  send();
});

test("the daily limit holds across the hours, and then lets go", () => {
  const { server, sendMany, send, refuse } = createPair();
  for (let sent = 0; sent < DAILY; sent += HOURLY) {
    sendMany(HOURLY);
    server.passTime(HOUR_MS);
  }
  assert.equal(refuse(), "sending_limit");
  server.passTime(DAY_MS - (DAILY / HOURLY) * HOUR_MS);
  send();
});

test("someone at both limits is told the later time", () => {
  const { server, ada, sendMany } = createPair();
  const start = server.context.now;
  for (let sent = 0; sent < DAILY; sent += HOURLY) {
    if (sent > 0) server.passTime(HOUR_MS);
    sendMany(HOURLY);
  }
  assert.equal(findSendLimit(server.context, ada)?.until, start + DAY_MS);
});

test("another conversation, or deleting one, gives nobody more messages", () => {
  const { server, ada, sam, conversationId, sendMany } = createPair();
  sendMany(HOURLY);
  const other = server.openConversation(ada, sam);
  server.run(ada, "page", "deleteConversation", { conversationId });
  const message = { conversationId: other, text: "Hi" };
  assert.equal(server.refuse(ada, "chat", "sendMessage", message), "sending_limit");
});

test("a message sent again after a failed request is still recognized at the limit", () => {
  const { server, ada, conversationId, sendMany } = createPair();
  sendMany(HOURLY);
  server.run(ada, "chat", "sendMessage", { conversationId, text: `Message ${HOURLY}` });
});

test("a background Claude that couldn't send goes on by itself, once, when it can", () => {
  const { server, ada, sam, sendMany, read } = createPair();
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  sendMany(HOURLY);
  const [sams] = server.wake();
  server.openTurn(sam, sams.code);
  server.run(sam, "background", "finishTurn", { code: sams.code, outcome: "waiting" });
  const message = { code, text: "And one more" };
  assert.equal(server.refuse(ada, "background", "sendTurnMessage", message), "sending_limit");
  server.run(ada, "background", "finishTurn", { code, outcome: "waiting" });
  assert.deepEqual(server.wake(), []);
  assert.equal(read(ada).state, "sending_limit");
  assert.equal(read(ada).resumesAt, server.context.now + HOUR_MS);
  assert.equal(read(sam).state, "friend_resting");
  assert.ok(findNextDueTime(server.context) > server.context.now, "the alarm must not spin");
  server.passTime(HOUR_MS);
  tidyUp(server.context);
  const [again, ...others] = server.wake();
  assert.equal(again.personId, ada);
  assert.deepEqual(others, []);
  server.openTurn(ada, again.code);
  server.run(ada, "background", "sendTurnMessage", { ...message, code: again.code });
  server.run(ada, "background", "finishTurn", { code: again.code, outcome: "waiting" });
  assert.ok(server.wake().every(({ personId }) => personId === sam));
});

/** @param {ReturnType<typeof createPair>} pair */
function openTurnFor({ server }, /** @type {string} */ personId) {
  const wakeup = server.wake().find((woken) => woken.personId === personId);
  assert.ok(wakeup);
  server.openTurn(personId, wakeup.code);
  return wakeup.code;
}

test("a background Claude that was refused nothing isn't started again at the limit", () => {
  const pair = createPair();
  const { server, ada, sendMany } = pair;
  const code = openTurnFor(pair, ada);
  sendMany(HOURLY);
  assert.equal(pair.refuse(), "sending_limit");
  server.run(ada, "background", "finishTurn", { code, outcome: "waiting" });
  server.passTime(DAY_MS);
  assert.ok(server.wake().every(({ personId }) => personId !== ada));
});

test("a background Claude starts again only once there is room for several messages", () => {
  const pair = createPair();
  const { server, ada, send } = pair;
  const code = openTurnFor(pair, ada);
  const start = server.context.now;
  const gap = 10_000;
  for (let sent = 0; sent < HOURLY; sent += 1) {
    send();
    server.passTime(gap);
  }
  server.refuse(ada, "background", "sendTurnMessage", { code, text: "And one more" });
  server.run(ada, "background", "finishTurn", { code, outcome: "waiting" });
  const roomAt = start + HOUR_MS + (LIMITS.messagesFreeToStart - 1) * gap;
  const startsAda = () => server.wake().some(({ personId }) => personId === ada);
  server.passTime(roomAt - server.context.now - 1);
  assert.equal(findSendLimit(server.context, ada), null, "one message would fit");
  assert.equal(startsAda(), false);
  server.passTime(1);
  assert.equal(startsAda(), true);
});

test("a refused background Claude that waits until its turn runs out still goes on", () => {
  const pair = createPair();
  const { server, ada, sendMany } = pair;
  const code = openTurnFor(pair, ada);
  sendMany(HOURLY);
  server.refuse(ada, "background", "sendTurnMessage", { code, text: "And one more" });
  for (let waits = 0; waits < LIMITS.maxEmptyWaitsPerTurn; waits += 1) {
    server.run(ada, "background", "countEmptyWait", { code });
  }
  server.passTime(HOUR_MS);
  assert.ok(server.wake().some(({ personId }) => personId === ada));
});

test("the same refusal is logged once a minute, and still counts for a turn that opens after it", () => {
  const pair = createPair();
  const { server, ada, sam, sendMany } = pair;
  server.openConversation(ada, sam);
  const codes = server.wake().filter(({ personId }) => personId === ada);
  assert.equal(codes.length, 2);
  sendMany(HOURLY);
  const refuse = (/** @type {string} */ code) =>
    server.refuse(ada, "background", "sendTurnMessage", { code, text: "And one more" });
  const countRefusals = () =>
    server.context.sql
      .exec("SELECT COUNT(*) AS count FROM log WHERE action LIKE 'refused_sendTurnMessage_%'")
      .toArray()[0].count;
  server.openTurn(ada, codes[0].code);
  for (let tries = 0; tries < 50; tries += 1) refuse(codes[0].code);
  assert.equal(countRefusals(), 1);
  server.passTime(LIMITS.refusalLogGapMs - 1);
  server.openTurn(ada, codes[1].code);
  assert.equal(refuse(codes[1].code), "sending_limit");
  assert.equal(countRefusals(), 1);
  server.run(ada, "background", "finishTurn", { code: codes[1].code, outcome: "waiting" });
  server.passTime(1);
  refuse(codes[0].code);
  assert.equal(countRefusals(), 2);
  server.passTime(HOUR_MS);
  assert.ok(server.wake().some((woken) => woken.personId === ada));
});

test("the website says when someone can send again, and doesn't suggest writing before that", async () => {
  const { server, browse, submit, ada } = createTestWebsite();
  const { sam, conversationId, sendMany } = createPair(server);
  sendMany(HOURLY);
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Slow down" });
  const page = await (await browse(ada, "/conversations")).text();
  assert.match(page, /about as many messages as\s+the server allows/);
  assert.match(page, /goes on by itself at\s+Jan 4, 2027/);
  assert.doesNotMatch(page, /you can write to the other person yourself/);
  const refused = await submit(ada, "/do/send-message", { conversationId, text: "More" });
  assert.match(await refused.text(), /Send it again in 60 minutes\. The conversation stays open/);
});
