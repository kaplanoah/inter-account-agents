import test from "node:test";
import assert from "node:assert/strict";
import { GUARD_REFUSAL } from "../worker/src/core/guard.js";
import { tidyUp } from "../worker/src/core/housekeeping.js";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { startTurn } from "../worker/src/core/turn-codes.js";
import { createTestServer, finishSetup } from "./test-server.js";

/** Ada's background Claude has written to Sam, and its chat waits for the answer. */
function waitForSam(starterBrief = {}, friendBrief = {}) {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  for (const personId of [ada, sam]) finishSetup(server, personId);
  const conversationId = server.openConversation(ada, sam, { starterBrief, friendBrief });
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  server.run(ada, "background", "sendTurnMessage", { code, text: "Thursday?" });
  const finish = () =>
    server.run(ada, "background", "finishTurn", { code, outcome: "waiting", canWait: true }).wait
      ?.id;
  const first = finish();
  assert.ok(first);
  const check = (id = first, personId = ada) =>
    server.run(personId, "background", "checkWait", { id }).state;
  const answer = (text = "Yes, at 7.") =>
    server.run(sam, "chat", "sendMessage", { conversationId, text });
  /** Whether a new chat of Ada's starts. */
  const startsNewChat = () => server.wake().some(({ personId }) => personId === ada);
  const refuseCode = () => server.refuse(ada, "background", "startGuardCheck", { code });
  const countStarts = () =>
    server.sql.exec("SELECT 1 FROM wakeup_counts WHERE person_id = ?", ada).toArray().length;
  return {
    ...{ server, ada, sam, conversationId, code, id: first },
    ...{ finish, check, answer, startsNewChat, refuseCode, countStarts },
  };
}

test("one chat carries a conversation on, each time the other side answers", () => {
  const { server, ada, code, id, finish, check, answer, startsNewChat, countStarts } = waitForSam();
  const starts = countStarts();
  assert.equal(startsNewChat(), false);
  assert.equal(check(), "waiting");

  answer();
  assert.equal(startsNewChat(), false);
  assert.equal(check(), "news");
  assert.equal(check(), "news", "an answer that got lost is given again");
  assert.equal(countStarts(), starts + 1, "it counts toward the daily limit");
  assert.equal(server.openTurn(ada, code).messages.at(-1)?.text, "Yes, at 7.");
  assert.equal(check(), "over");
  server.passTime(LIMITS.turnSilenceMs);
  assert.equal(startsNewChat(), false, "opening the turn settles the wake-up");

  const second = finish();
  assert.notEqual(second, id);
  assert.equal(check(second ?? ""), "waiting");
  answer("Or Friday?");
  assert.equal(startsNewChat(), false);
  assert.equal(check(second ?? ""), "news");
});

test("a waiting chat's code does nothing until the server has something new", () => {
  const { server, ada, code, answer, startsNewChat, refuseCode } = waitForSam();
  assert.equal(refuseCode(), "turn_over");
  const input = { code, text: "Hi", outcome: "waiting", guardAnswer: "x", ownerAnswer: "Yes." };
  for (const name of /** @type {const} */ ([
    "openTurn",
    "sendTurnMessage",
    "readNewMessages",
    "finishTurn",
  ])) {
    assert.equal(server.refuse(ada, "background", name, input), "turn_over", name);
  }
  answer();
  startsNewChat();
  assert.equal(server.refuse(ada, "background", "readNewMessages", { code }), "not_opened");
});

test("a woken chat whose tools aren't locked anymore gets nothing", () => {
  const { server, ada, code, answer, startsNewChat, refuseCode, check } = waitForSam();
  answer();
  startsNewChat();
  server.tryLockedTool(ada, code);
  const input = { code, guardAnswer: GUARD_REFUSAL };
  assert.equal(server.run(ada, "background", "openTurn", input), null);
  assert.equal(refuseCode(), "turn_over");
  assert.equal(check(), "over");
});

test("a chat that stopped asking is replaced by a new one at once", () => {
  const { server, answer, startsNewChat, refuseCode, check } = waitForSam();
  server.passTime(LIMITS.waitSilenceMs);
  answer();
  assert.equal(startsNewChat(), true);
  assert.equal(check(), "over");
  assert.equal(refuseCode(), "turn_over");
});

test("a chat that was told and doesn't open its turn is replaced by a new one", () => {
  const { server, ada, code, answer, startsNewChat, refuseCode, check } = waitForSam();
  answer();
  assert.equal(startsNewChat(), false);
  server.passTime(LIMITS.turnSilenceMs - 1);
  server.tryLockedTool(ada, code);
  server.passTime(1);
  assert.equal(startsNewChat(), false, "one that has begun its lock check gets longer");
  server.passTime(LIMITS.turnSilenceMs);
  assert.equal(startsNewChat(), true);
  assert.equal(refuseCode(), "turn_over");
  assert.equal(check(), "over");
});

test("the daily limit holds a waiting chat too, and it goes on after that", () => {
  const { server, ada, answer, startsNewChat, check } = waitForSam();
  for (let count = 0; count < LIMITS.wakeupsPerPersonPerDay; count += 1) {
    const { now } = server.context;
    server.sql.exec("INSERT INTO wakeup_counts (person_id, sent_at) VALUES (?, ?)", ada, now);
  }
  answer();
  assert.equal(startsNewChat(), false);
  assert.equal(check(), "waiting");
  server.passTime(DAY_MS);
  check();
  assert.equal(startsNewChat(), false);
  assert.equal(check(), "news");
});

test("the other side finishing wakes a waiting chat, to write its report", () => {
  const { server, ada, sam, conversationId, code, startsNewChat, check } = waitForSam();
  server.run(sam, "page", "stopConversation", { conversationId });
  assert.equal(startsNewChat(), false);
  assert.equal(check(), "news");
  assert.equal(server.openTurn(ada, code).status, "closing");
});

test("a wait ends on time, and never lasts past the brief", () => {
  const long = waitForSam({ days: 20 });
  long.server.passTime(LIMITS.waitMs);
  assert.equal(long.check(), "over");
  tidyUp(long.server.context);
  assert.deepEqual(long.server.sql.exec("SELECT 1 FROM waits").toArray(), []);

  const short = waitForSam({ days: 1 });
  short.server.passTime(DAY_MS - 1);
  assert.equal(short.check(), "waiting");
  short.server.passTime(1);
  assert.equal(short.check(), "over");
});

test("a wait is only its own person's", () => {
  const { server, sam, id, check } = waitForSam();
  assert.equal(check(id, sam), "over");
  assert.equal(check("guess"), "over");
  server.run(sam, "background", "cancelWait", { id });
  assert.equal(check(), "waiting");
  const kept = JSON.stringify(server.sql.exec("SELECT * FROM waits").toArray());
  assert.doesNotMatch(kept, new RegExp(id));
});

test("whatever stops a Claude also ends its chat's wait", () => {
  /** @type {Record<string, (pair: ReturnType<typeof waitForSam>) => void>} */
  const stops = {
    "your off switch": ({ server, ada }) => {
      server.run(ada, "chat", "pause");
      server.run(ada, "page", "unpause");
    },
    "the host's off switch": ({ server, ada }) => {
      server.run(ada, "page", "setServerPaused", { isPaused: true });
      server.run(ada, "page", "setServerPaused", { isPaused: false });
    },
    "ending the conversation": ({ server, ada, conversationId }) =>
      server.run(ada, "page", "stopConversation", { conversationId }),
    "the conversation running out": ({ server, sam, conversationId }) => {
      server.run(sam, "page", "stopConversation", { conversationId });
      server.passTime(LIMITS.closingMs);
      tidyUp(server.context);
    },
    "deleting the conversation": ({ server, ada, conversationId }) =>
      server.run(ada, "page", "deleteConversation", { conversationId }),
    "a newer turn": ({ server, ada, conversationId }) =>
      startTurn(server.context, ada, conversationId),
    "removing the background Claude": ({ server, ada }) =>
      server.run(ada, "page", "forgetWakeSettings"),
    "disconnecting everything": ({ server, ada }) => server.run(ada, "page", "forgetConnections"),
    "removing the other person": ({ server, ada, sam }) =>
      server.run(ada, "page", "removePerson", { personId: sam }),
    "a new brief": ({ server, ada, conversationId }) => {
      const { id } = server.run(ada, "chat", "proposeBrief", { conversationId, goal: "Go on." });
      server.run(ada, "page", "approveBrief", { briefId: id });
    },
    "its own app": ({ server, ada, id }) => server.run(ada, "background", "cancelWait", { id }),
  };
  for (const [name, stop] of Object.entries(stops)) {
    const pair = waitForSam();
    stop(pair);
    assert.equal(pair.check(), "over", name);
    assert.equal(pair.refuseCode(), "turn_over", name);
  }
});

test("a new brief starts in one new chat, also when the old one was already at work", () => {
  /** @type {Record<string, (pair: ReturnType<typeof waitForSam>) => void>} */
  const states = {
    "told of a message": ({ answer, startsNewChat }) => {
      answer();
      assert.equal(startsNewChat(), false);
    },
    "its turn open": ({ server, ada, code, answer, startsNewChat }) => {
      answer();
      startsNewChat();
      server.openTurn(ada, code);
    },
  };
  for (const [name, reach] of Object.entries(states)) {
    const pair = waitForSam();
    const { server, ada, conversationId, code } = pair;
    reach(pair);
    const { id } = server.run(ada, "chat", "proposeBrief", { conversationId, goal: "Go on." });
    server.run(ada, "page", "approveBrief", { briefId: id });
    assert.equal(pair.check(), "over", name);
    assert.equal(pair.refuseCode(), "turn_over", name);
    const input = { code, outcome: "waiting", canWait: true };
    assert.equal(server.refuse(ada, "background", "finishTurn", input), "turn_over", name);
    const started = server.wake().filter(({ personId }) => personId === ada);
    assert.equal(started.length, 1, name);
    assert.equal(server.openTurn(ada, started[0].code).brief.goal, "Go on.", name);
    server.passTime(LIMITS.turnSilenceMs);
    assert.equal(pair.startsNewChat(), false, name);
  }
});

test("a message isn't lost when a new brief cuts a turn short after the other brief ended", () => {
  const { server, ada, conversationId, answer, startsNewChat, check } = waitForSam({}, { days: 1 });
  server.passTime(DAY_MS - 1);
  check();
  answer();
  assert.equal(startsNewChat(), false);
  server.passTime(1);
  tidyUp(server.context);
  const { id } = server.run(ada, "chat", "proposeBrief", { conversationId, goal: "Go on." });
  server.run(ada, "page", "approveBrief", { briefId: id });
  const next = server.wake().find(({ personId }) => personId === ada);
  assert.equal(server.openTurn(ada, next?.code ?? "").messages.at(-1)?.text, "Yes, at 7.");
});

test("an off switch doesn't start a waiting chat, not even to say that its wait is over", () => {
  const { server, ada, check } = waitForSam();
  server.run(ada, "chat", "pause");
  assert.equal(check(), "waiting");
  server.run(ada, "page", "unpause");
  assert.equal(check(), "over");
});

test("writing yourself leaves your background Claude waiting for the answer", () => {
  const { server, ada, conversationId, check } = waitForSam();
  server.run(ada, "chat", "sendMessage", { conversationId, text: "Or Friday." });
  assert.equal(check(), "waiting");
});

test("only so many of someone's chats wait at once, and the rest start new ones", () => {
  const { server, ada, sam, check } = waitForSam();
  const openAnother = () => {
    server.openConversation(ada, sam);
    const { code } = server.wake().find(({ personId }) => personId === ada) ?? { code: "" };
    server.openTurn(ada, code);
    const input = { code, outcome: /** @type {const} */ ("waiting"), canWait: true };
    return server.run(ada, "background", "finishTurn", input).wait;
  };
  for (let count = 1; count < LIMITS.maxWaitsPerPerson; count += 1) assert.ok(openAnother());
  assert.equal(openAnother(), null);
  server.passTime(LIMITS.waitSilenceMs);
  check();
  assert.ok(openAnother(), "a chat that stopped asking takes no place");
});

test("the whole server has room for only so many waiting chats", () => {
  const { server, ada, code, id, answer, startsNewChat, finish } = waitForSam();
  const { now } = server.context;
  for (let count = 0; count < LIMITS.maxWaits; count += 1) {
    const personId = server.invite(`Guest ${count}`, `github:${100 + count}`);
    server.sql.exec(
      `INSERT INTO waits (person_id, conversation_id, brief_id, code_hash, id_hash, started_at,
         checked_at, ends_at)
       SELECT ?, conversation_id, brief_id, code_hash, ?, ?, ?, ? FROM waits WHERE person_id = ?`,
      personId,
      `wait-${count}`,
      now,
      now,
      now + DAY_MS,
      ada,
    );
  }
  answer();
  startsNewChat();
  server.openTurn(ada, code);
  assert.equal(finish(), undefined);
  assert.equal(server.run(ada, "background", "checkWait", { id }).state, "over");
});
