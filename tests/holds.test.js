import test from "node:test";
import assert from "node:assert/strict";
import { claimAlerts, finishAlert } from "../worker/src/core/alerts.js";
import { findNextDueTime, tidyUp } from "../worker/src/core/housekeeping.js";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { claimWakeups, failWakeup, postponeWakeup } from "../worker/src/core/wakeups.js";
import { createTestServer, finishSetup } from "./test-server.js";
import { createTestWebsite } from "./test-website.js";

const [FIRST_RETRY_MS, SECOND_RETRY_MS] = LIMITS.missedTurnRetryMs;

/** @param {ReturnType<typeof createTestServer>} [server] */
function createPair(server = createTestServer()) {
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  finishSetup(server, ada);
  finishSetup(server, sam);
  const conversationId = server.openConversation(ada, sam);
  const read = (/** @type {string} */ personId) =>
    server.run(personId, "page", "readConversation", { conversationId });
  /** Sends the alerts that are due, and gives one person's. @param {string} personId */
  const takeAlerts = (personId) => {
    const sent = claimAlerts(server.context);
    for (const alert of sent) finishAlert(server.context, alert);
    return sent.filter((alert) => alert.personId === personId).map(({ kind }) => kind);
  };
  takeAlerts(ada);
  return { server, ada, sam, conversationId, read, takeAlerts };
}

test("a Claude at its limit is said to be, to both people, and goes on by itself", () => {
  const { server, ada, sam, read, takeAlerts } = createPair();
  const [wakeup] = claimWakeups(server.context);
  postponeWakeup(server.context, wakeup.id, 2 * DAY_MS);
  assert.equal(read(ada).state, "resting");
  assert.equal(read(sam).state, "friend_resting");
  assert.equal(read(ada).resumesAt, server.context.now + 2 * DAY_MS);
  assert.equal(server.run(ada, "chat", "readOverview").setupStep, "done");
  assert.deepEqual(takeAlerts(ada), ["resting"]);

  // The code of the session that never started must not count as a second miss.
  server.passTime(LIMITS.turnStartMs);
  tidyUp(server.context);
  assert.deepEqual(claimWakeups(server.context), []);
  assert.deepEqual(takeAlerts(ada), []);

  server.passTime(2 * DAY_MS - LIMITS.turnStartMs);
  const [turn] = server.wake();
  assert.equal(turn.personId, ada);
  server.run(ada, "background", "openTurn", { code: turn.code });
  assert.equal(read(sam).state, "going");
});

test("a Claude that keeps stopping is tried less and less often, and its owner told once", () => {
  const { server, ada, read, takeAlerts } = createPair();
  for (const [index, retryMs] of [FIRST_RETRY_MS, SECOND_RETRY_MS, DAY_MS, DAY_MS].entries()) {
    const [turn] = server.wake();
    assert.equal(turn.personId, ada);
    // Whether it never opens its turn or breaks off after, it hasn't answered.
    if (index % 2 === 1) server.run(ada, "background", "openTurn", { code: turn.code });
    server.passTime(index % 2 === 1 ? LIMITS.turnLengthMs : LIMITS.turnStartMs);
    tidyUp(server.context);
    assert.equal(read(ada).state, "resting");
    assert.deepEqual(takeAlerts(ada), index === 0 ? ["resting"] : []);
    server.passTime(retryMs - 1);
    assert.deepEqual(server.wake(), []);
    server.passTime(1);
  }
  const [{ code }] = server.wake();
  server.run(ada, "background", "openTurn", { code });
  server.run(ada, "background", "sendTurnMessage", { code, text: "Sorry, I'm back." });
  assert.equal(read(ada).state, "going");
  server.passTime(LIMITS.turnLengthMs);
  tidyUp(server.context);
  assert.deepEqual(takeAlerts(ada), []);
});

test("messages that arrive while a Claude rests don't start it early", () => {
  const { server, ada, sam, conversationId, takeAlerts } = createPair();
  const [wakeup] = claimWakeups(server.context);
  postponeWakeup(server.context, wakeup.id, null);
  server.run(sam, "page", "sendMessage", { conversationId, text: "Hello?" });
  assert.deepEqual(claimWakeups(server.context), []);
  takeAlerts(ada);
  assert.ok(findNextDueTime(server.context) > server.context.now, "the alarm must not spin");
  server.passTime(FIRST_RETRY_MS);
  assert.deepEqual(
    server.wake().map(({ personId }) => personId),
    [ada],
  );
});

test("the daily limit is explained to both people", () => {
  const { server, ada, sam, conversationId, read, takeAlerts } = createPair();
  server.wake();
  for (let count = 1; count < LIMITS.wakeupsPerPersonPerDay; count += 1) {
    server.run(sam, "page", "startTaskTest");
  }
  for (const text of ["One", "Two"]) {
    server.run(ada, "page", "sendMessage", { conversationId, text });
    assert.deepEqual(server.wake(), []);
  }
  assert.deepEqual(takeAlerts(sam), ["resting"]);
  assert.equal(server.run(sam, "page", "readOverview").hold?.reason, "daily_limit");
  assert.equal(read(ada).state, "friend_resting");
});

test("once a broken task is fixed, its conversations go on without being asked", () => {
  const { server, ada, read } = createPair();
  const [wakeup] = claimWakeups(server.context);
  failWakeup(server.context, wakeup.id);
  assert.equal(read(ada).state, "setup_needed");
  assert.deepEqual(server.wake(), []);
  finishSetup(server, ada);
  assert.deepEqual(
    server.wake().map(({ personId }) => personId),
    [ada],
  );
});

test("the website says when a resting Claude goes on, and lets its owner test it", async () => {
  const { server, browse, ada } = createTestWebsite();
  const { conversationId } = createPair(server);
  const [wakeup] = claimWakeups(server.context);
  postponeWakeup(server.context, wakeup.id, null);
  for (const path of ["/", "/setup"]) {
    const page = await (await browse(ada, path)).text();
    assert.match(page, /run out of usage/);
    assert.match(page, /goes on by itself at\s+Jan 4, 2027/);
    assert.match(page, /action="\/do\/test-task"/);
  }
  const page = await (await browse(ada, `/conversations/${conversationId}`)).text();
  assert.match(page, /It is tried again at Jan 4, 2027/);
});

test("a wake-up still being retried isn't mistaken for a Claude that stopped", () => {
  const { server, ada, read, takeAlerts } = createPair();
  // Every try gets an unclear answer. The last gap is longer than a session gets to start.
  for (let minutes = 0; minutes < 30; minutes += 1) {
    tidyUp(server.context);
    claimWakeups(server.context);
    assert.deepEqual(takeAlerts(ada), []);
    server.passTime(60_000);
  }
  assert.equal(read(ada).state, "going");
});
