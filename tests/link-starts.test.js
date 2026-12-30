import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { ConversationKeys } from "../worker/src/conversation-keys.js";
import { findHold } from "../worker/src/core/holds.js";
import { findNextDueTime, tidyUp } from "../worker/src/core/housekeeping.js";
import { DAY_MS, HOUR_MS, LIMITS } from "../worker/src/core/limits.js";
import { claimWakeups, holdUnguardedTask } from "../worker/src/core/wakeups.js";
import { clearInstructions, saveInstructions } from "../worker/src/link/instructions.js";
import {
  letClaudeAnswer,
  noteOwnerWrote,
  stopAnswering,
} from "../worker/src/link/link-answering.js";
import { LINK_LIMITS } from "../worker/src/link/link-limits.js";
import { restrictLinks } from "../worker/src/link/link-restores.js";
import { findNextLinkStart, recordLinkStartResult } from "../worker/src/link/link-starts.js";
import { claimDueLinkStarts } from "../worker/src/link/link-upkeep.js";
import { addLink, confirmLink, endLink, pauseLink, resumeLink } from "../worker/src/link/links.js";
import { openOwnKey } from "../worker/src/link/own-system.js";
import { createFakeKeyNamespace } from "./fake-key-namespace.js";
import { createTestServer } from "./test-server.js";

const MINUTE_MS = 60_000;
const { publicKey: ownKey } = await openOwnKey("x".repeat(32));
const systemKeys = await Promise.all(
  ["a", "b", "c", "d"].map(async (letter) => (await openOwnKey(letter.repeat(32))).publicKey),
);
const SETTINGS = {
  fireUrl: "https://api.anthropic.com/v1/claude_code/routines/trig_1/fire",
  sealedKey: "sealed",
};

/** A server whose host has a background Claude and linked systems, which it answers. */
function createAnsweringServer(linkCount = 1) {
  const server = createTestServer();
  const { context, sql, ada } = server;
  const namespace = createFakeKeyNamespace();
  const instructionKeys = new ConversationKeys(namespace, "x".repeat(32), "instructions-key");
  const open = () => context;
  server.run(ada, "page", "saveWakeSettings", SETTINGS);
  const links = Array.from({ length: linkCount }, (_, index) => `link-${index}`);
  for (const [index, id] of links.entries()) {
    addLink(context, { id, ownerId: ada, name: `System ${index}` });
    confirm(id, index);
    letClaudeAnswer(context, id);
  }
  /** @param {string} id @param {number} index */
  function confirm(id, index) {
    const confirmation = {
      termsVersion: 1,
      address: "https://sams-system.example/a2a",
      sender: `system-${index}`,
      receiver: "adas-server",
      publicKey: systemKeys[index],
      otherSignInId: "github:2",
    };
    confirmLink(context, id, confirmation, ownKey);
  }
  return {
    ...server,
    namespace,
    links,
    confirm,
    /** @param {string} [linkId] @param {"in" | "out"} [direction] */
    receive: (linkId = links[0], direction = "in") => {
      sql.exec(
        `INSERT INTO link_messages (link_id, direction, message_id, body, stored_at)
         VALUES (?, ?, ?, '', ?)`,
        linkId,
        direction,
        randomUUID(),
        context.now,
      );
    },
    claim: () => claimDueLinkStarts(open, { namespace, instructionKeys }),
    /** @param {string} text */
    instruct: (text) =>
      saveInstructions(open, instructionKeys, { personId: ada, via: "page" }, text),
    /** What opening a turn does to it. @param {string} [linkId] */
    openTurn: (linkId = links[0]) => {
      sql.exec(
        "UPDATE link_turns SET is_opened = 1, last_seen_at = ?, expires_at = ? WHERE link_id = ?",
        context.now,
        context.now + LIMITS.turnLengthMs,
        linkId,
      );
      sql.exec(
        `UPDATE link_answering SET attempts = 0, retry_at = 0, read_to =
           (SELECT MAX(number) FROM link_messages WHERE link_id = ?1) WHERE link_id = ?1`,
        linkId,
      );
    },
    countTurns: () => sql.exec("SELECT 1 FROM link_turns").toArray().length,
    due: () => findNextLinkStart(context),
  };
}

test("a linked system's message starts its owner's Claude once", async () => {
  const { context, receive, claim, due, ada } = createAnsweringServer();
  assert.deepEqual(await claim(), []);
  assert.equal(due(), null);
  receive();
  receive();
  assert.equal(findNextDueTime(context), context.now);
  const [start, ...others] = await claim();
  assert.deepEqual(others, []);
  assert.equal(start.personId, ada);
  assert.equal(start.fireUrl, SETTINGS.fireUrl);
  recordLinkStartResult(context, start, "sent");
  assert.deepEqual(await claim(), []);
  assert.equal(due(), context.now + LIMITS.turnStartMs);
});

test("what this side wrote starts nothing, and neither does what the owner has answered", async () => {
  const { context, links, receive, claim, countTurns } = createAnsweringServer();
  receive(links[0], "out");
  assert.deepEqual(await claim(), []);
  receive();
  noteOwnerWrote(context, links[0]);
  assert.deepEqual(await claim(), []);
  receive();
  assert.equal((await claim()).length, 1);
  noteOwnerWrote(context, links[0]);
  assert.equal(countTurns(), 0, "a chat on its way has nothing left to do");
});

test("messages from before it was turned on start nothing by themselves", async () => {
  const { context, links, receive, claim } = createAnsweringServer();
  stopAnswering(context, links[0]);
  receive();
  assert.deepEqual(await claim(), []);
  letClaudeAnswer(context, links[0]);
  assert.deepEqual(await claim(), []);
  receive();
  assert.equal((await claim()).length, 1);
});

test("whatever stops a link ends its turn, and it goes on by itself after that", async () => {
  const server = createAnsweringServer();
  const { context, links, sql, ada, run, receive, claim, openTurn, countTurns, due } = server;
  const [linkId] = links;
  const page = /** @type {const} */ ([ada, "page"]);
  /** @type {Record<string, [() => unknown, () => unknown]>} */
  const stops = {
    "the owner's switch": [() => run(...page, "pause"), () => run(...page, "unpause")],
    "the server's switch": [
      () => run(...page, "setServerPaused", { isPaused: true }),
      () => run(...page, "setServerPaused", { isPaused: false }),
    ],
    "a pause": [
      () => pauseLink(context, linkId, "owner"),
      () => resumeLink(context, linkId, "owner"),
    ],
    "a database that was put back": [
      () => pauseLink(context, linkId, "restored"),
      () => resumeLink(context, linkId, "restored"),
    ],
    "removed settings": [
      () => run(...page, "forgetWakeSettings"),
      () => run(...page, "saveWakeSettings", SETTINGS),
    ],
    "a missing lock": [
      () => {
        sql.exec("INSERT INTO guard_failures (person_id) VALUES (?)", ada);
      },
      () => sql.exec("DELETE FROM guard_failures"),
    ],
  };
  for (const [name, [stop, goOn]] of Object.entries(stops)) {
    receive();
    assert.equal((await claim()).length, 1, name);
    openTurn();
    stop();
    if (name !== "a missing lock") assert.equal(countTurns(), 0, name);
    context.now += LIMITS.turnSilenceMs;
    if (name === "a missing lock") receive();
    assert.deepEqual(await claim(), [], name);
    goOn();
    assert.equal(due(), context.now, name);
    assert.equal((await claim()).length, 1, name);
    openTurn();
    sql.exec("DELETE FROM link_turns");
    context.now += HOUR_MS;
  }
  receive();
  await claim();
  endLink(context, linkId, "page");
  assert.equal(countTurns(), 0);
  assert.deepEqual(await claim(), []);
});

test("new keys and new Instructions end a turn, and a new chat takes over", async () => {
  const server = createAnsweringServer();
  const { context, ada, confirm, instruct, receive, claim, openTurn, countTurns } = server;
  receive();
  const [first] = await claim();
  openTurn();
  await instruct("Never name a price.");
  assert.equal(countTurns(), 0);
  const [second] = await claim();
  assert.notEqual(second.turnCode, first.turnCode);
  openTurn();
  clearInstructions(context, { personId: ada, via: "page" });
  assert.equal(countTurns(), 0);
  await claim();
  openTurn();
  confirm("link-0", 1);
  assert.equal(countTurns(), 0);
  assert.equal((await claim()).length, 1);
});

test("a conversation's chat without the lock ends the turns on links too", async () => {
  const server = createAnsweringServer();
  const { context, ada, receive, claim, openTurn, countTurns, invite, openConversation } = server;
  receive();
  await claim();
  openTurn();
  holdUnguardedTask(context, ada, openConversation(invite("Sam", "github:2"), ada));
  assert.equal(countTurns(), 0);
  context.now += DAY_MS;
  assert.deepEqual(await claim(), [], "until the owner's own test passes");
});

test("nothing starts, or is used up, while the Instructions can't be read", async (t) => {
  const server = createAnsweringServer();
  const { context, sql, namespace, instruct, receive, claim, due } = server;
  await instruct("Never name a price.");
  receive();
  const countStarts = () => sql.exec("SELECT 1 FROM wakeup_counts").toArray().length;
  sql.exec("UPDATE instructions SET key_id = 'gone'");
  assert.deepEqual(await claim(), []);
  assert.equal(due(), context.now + LINK_LIMITS.startRetryMs);
  await instruct("Never name a price.");
  assert.equal(due(), context.now, "saving them again goes on at once");

  t.mock.method(console, "error", () => {});
  const { get } = namespace;
  namespace.get = async () => {
    throw new Error("KV is down.");
  };
  assert.deepEqual(await claim(), []);
  assert.equal(countStarts(), 0);
  namespace.get = get;
  context.now += LINK_LIMITS.startRetryMs;
  assert.equal((await claim()).length, 1);
  assert.equal(countStarts(), 1);
});

test("a database that was put back starts nothing", async () => {
  const { context, sql, namespace, receive, claim } = createAnsweringServer();
  restrictLinks(context, () => {});
  await namespace.put("link-mark", "from-after-that-time");
  receive();
  assert.deepEqual(await claim(), []);
  assert.equal(sql.exec("SELECT reason FROM link_pauses").toArray()[0].reason, "restored");
});

test("busy links wait at their own limits, and leave room for conversations", async () => {
  const server = createAnsweringServer(3);
  const { context, sql, ada, links, receive, claim, invite, openConversation, due } = server;
  const begin = context.now;
  /** @type {Record<string, number>} */
  const counts = {};
  const goAround = async (/** @type {string[]} */ busy) => {
    for (const id of busy) receive(id);
    for (const { linkId } of await claim()) {
      counts[linkId] = (counts[linkId] ?? 0) + 1;
      sql.exec("DELETE FROM link_turns");
      noteOwnerWrote(context, linkId);
    }
  };
  for (let round = 0; round < 15; round += 1) await goAround([links[0]]);
  assert.equal(counts[links[0]], LINK_LIMITS.startsPerHour);
  assert.equal(due(), begin + HOUR_MS);
  for (let round = 0; round < 5; round += 1) await goAround(links);
  const total = () => Object.values(counts).reduce((sum, count) => sum + count, 0);
  assert.equal(total(), LINK_LIMITS.startsPerHourForAll, "a waiting link holds up no other");
  while (context.now < begin + DAY_MS - HOUR_MS) {
    context.now += HOUR_MS;
    for (let round = 0; round < 12; round += 1) await goAround(links);
  }
  assert.equal(total(), LINK_LIMITS.startsPerDayForAll);
  assert.equal(Math.max(...Object.values(counts)) <= LINK_LIMITS.startsPerDay, true);

  const sam = invite("Sam", "github:2");
  const conversationId = openConversation(sam, ada);
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Is Thursday free?" });
  const started = claimWakeups(context).map(({ personId }) => personId);
  assert.ok(started.includes(ada));
});

test("two Claudes that keep each other going stop until the owner looks", async () => {
  const { context, sql, links, receive, claim, due } = createAnsweringServer();
  const answerOnce = async () => {
    context.now += HOUR_MS / 5;
    receive();
    const { length } = await claim();
    sql.exec("DELETE FROM link_turns");
    sql.exec(
      "UPDATE link_answering SET attempts = 0, retry_at = 0, read_to = (SELECT MAX(number) FROM link_messages)",
    );
    return length;
  };
  for (let start = 0; start < LINK_LIMITS.startsAlone; start += 1) {
    assert.equal(await answerOnce(), 1);
  }
  assert.equal(await answerOnce(), 0);
  receive();
  assert.equal(due(), null);
  letClaudeAnswer(context, links[0]);
  assert.equal((await claim()).length, 1);
});

test("a start that may not have arrived is tried again, and a refused one holds the task", async () => {
  const { context, ada, receive, claim, due } = createAnsweringServer();
  receive();
  const [first] = await claim();
  recordLinkStartResult(context, first, "unclear");
  assert.equal(due(), context.now + LIMITS.deliveryLeaseMs);
  context.now += LIMITS.deliveryLeaseMs;
  const [second] = await claim();
  assert.notEqual(second.turnCode, first.turnCode);
  recordLinkStartResult(context, first, "refused");
  assert.equal(findHold(context, ada), null, "a late answer says nothing about the new start");
  recordLinkStartResult(context, second, { retryAfterMs: 40 * MINUTE_MS });
  assert.equal(findHold(context, ada)?.reason, "resting");
  assert.equal(due(), context.now + 40 * MINUTE_MS);
  context.now += 40 * MINUTE_MS;
  const [third] = await claim();
  recordLinkStartResult(context, third, "refused");
  assert.equal(findHold(context, ada)?.reason, "broken");
  assert.ok((due() ?? 0) > context.now);
});

test("a start that never works out stops after a few tries, and never repeats at once", async () => {
  const { context, ada, receive, claim, due } = createAnsweringServer();
  receive();
  let starts = 0;
  while (findHold(context, ada)?.reason !== "broken") {
    starts += (await claim()).length;
    tidyUp(context);
    const next = due() ?? assert.fail("It should be tried again.");
    assert.ok(next > context.now);
    context.now = next;
    assert.ok(starts <= LIMITS.maxWakeupAttempts);
    if (starts === LIMITS.maxWakeupAttempts) await claim();
  }
  assert.equal(starts, LIMITS.maxWakeupAttempts);
});

test("a chat that breaks off gives its messages back, unless it has answered", async () => {
  const { context, sql, ada, receive, claim, openTurn, due } = createAnsweringServer();
  receive();
  const [start] = await claim();
  recordLinkStartResult(context, start, "sent");
  openTurn();
  assert.equal(due(), context.now + LIMITS.turnLengthMs);
  context.now += LIMITS.turnLengthMs;
  tidyUp(context);
  assert.equal(findHold(context, ada)?.reason, "resting");
  context.now = due() ?? assert.fail("The message is still unread.");
  const [again] = await claim();
  recordLinkStartResult(context, again, "sent");
  openTurn();
  sql.exec("UPDATE link_turns SET has_answered = 1");
  context.now += LIMITS.turnLengthMs;
  tidyUp(context);
  assert.equal(findHold(context, ada), null);
  assert.equal(due(), null);
});

test("a message during a turn waits for that chat first", async () => {
  const { context, receive, claim, openTurn, due } = createAnsweringServer();
  receive();
  await claim();
  openTurn();
  receive();
  assert.deepEqual(await claim(), []);
  assert.equal(due(), context.now + LIMITS.turnSilenceMs);
  context.now += LIMITS.turnSilenceMs;
  assert.equal((await claim()).length, 1);
});

test("Instructions that change while a start is prepared start nothing until the next look", async () => {
  const { namespace, instruct, receive, claim } = createAnsweringServer();
  await instruct("Never name a price.");
  receive();
  const { get } = namespace;
  namespace.get = async (/** @type {any} */ names) => {
    namespace.get = get;
    await instruct("Name no price or place.");
    return get(names);
  };
  assert.deepEqual(await claim(), []);
  assert.equal((await claim()).length, 1);
});
