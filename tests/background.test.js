import test from "node:test";
import assert from "node:assert/strict";
import { GUARD_REFUSAL } from "../worker/src/core/guard.js";
import { findNextDueTime, tidyUp } from "../worker/src/core/housekeeping.js";
import { DAY_MS, HOUR_MS, LIMITS } from "../worker/src/core/limits.js";
import {
  claimWakeups,
  failWakeup,
  finishWakeup,
  postponeWakeup,
} from "../worker/src/core/wakeups.js";
import { createTestServer, finishSetup } from "./test-server.js";

/** Two people who both have a background Claude, in one open conversation Ada started. */
function createTalkingPair(briefs = {}) {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  server.connectBackground(ada);
  server.connectBackground(sam);
  return { server, ada, sam, conversationId: server.openConversation(ada, sam, briefs) };
}

test("two background Claudes carry a conversation until both have reported, and leave it open", () => {
  const { server, ada, sam, conversationId } = createTalkingPair();

  const [adaTurn] = server.wake();
  assert.equal(adaTurn.personId, ada);
  const opened = server.openTurn(ada, adaTurn.code);
  assert.equal(opened.brief.goal, "Agree on a time and place.");
  assert.deepEqual(opened.messages, []);
  server.run(ada, "background", "sendTurnMessage", { code: adaTurn.code, text: "Thursday?" });
  server.run(ada, "background", "finishTurn", { code: adaTurn.code, outcome: "waiting" });

  const [samTurn] = server.wake();
  assert.equal(samTurn.personId, sam);
  const { messages } = server.openTurn(sam, samTurn.code);
  assert.equal(messages[0].text, "Thursday?");
  server.run(sam, "background", "sendTurnMessage", { code: samTurn.code, text: "Yes, at 7." });
  server.run(sam, "background", "finishTurn", { code: samTurn.code, outcome: "waiting" });

  const [second] = server.wake();
  server.openTurn(ada, second.code);
  server.run(ada, "background", "finishTurn", {
    code: second.code,
    outcome: "done",
    note: "Dinner is Thursday at 7.",
    nextStep: "Nothing is left to do.",
  });

  const [last] = server.wake();
  assert.equal(last.personId, sam, "Sam's Claude hasn't told Sam yet");
  const lastTurn = server.openTurn(sam, last.code);
  assert.equal(lastTurn.status, "open");
  assert.equal(lastTurn.haveOthersReported, true);
  server.run(sam, "background", "finishTurn", {
    code: last.code,
    outcome: "done",
    note: "You have dinner on Thursday.",
    nextStep: "Nothing is left to do.",
  });

  assert.deepEqual(server.wake(), []);
  const seen = server.run(ada, "chat", "readConversation", { conversationId });
  assert.equal(seen.status, "open");
  assert.equal(seen.state, "quiet");
  assert.equal(seen.note, "Dinner is Thursday at 7.");
  assert.doesNotMatch(JSON.stringify(seen), /You have dinner/);

  server.passTime(60 * DAY_MS);
  tidyUp(server.context);
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Could we do Friday instead?" });
  const [later] = server.wake();
  assert.equal(later.personId, ada, "months later, one message is enough to go on");
  const { brief, lastReport, haveOthersReported } = server.openTurn(ada, later.code);
  assert.equal(brief.goal, "Agree on a time and place.");
  assert.equal(lastReport?.note, "Dinner is Thursday at 7.");
  assert.equal(haveOthersReported, false);
});

test("a report given while the other side still listens starts nobody twice", () => {
  const { server, ada, sam, conversationId } = createTalkingPair();
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  const report = { outcome: /** @type {const} */ ("done"), note: "Agreed.", nextStep: "Nothing." };
  server.run(ada, "background", "sendTurnMessage", { code, text: "Thursday at 7?" });
  const [sams] = server.wake();
  server.openTurn(sam, sams.code);
  server.run(sam, "background", "sendTurnMessage", { code: sams.code, text: "Yes." });
  server.run(ada, "background", "readNewMessages", { code });
  const listen = () => server.run(sam, "background", "readNewMessages", { code: sams.code });
  assert.equal(listen().haveOthersReported, false);
  server.run(ada, "background", "finishTurn", { code, ...report });
  assert.equal(listen().haveOthersReported, true);
  server.run(sam, "background", "finishTurn", { code: sams.code, ...report });
  server.passTime(LIMITS.turnLengthMs);
  tidyUp(server.context);
  assert.deepEqual(server.wake(), []);
  assert.equal(server.run(sam, "chat", "readConversation", { conversationId }).state, "quiet");
});

test("a message that arrives while a Claude reports still starts it", () => {
  const { server, ada, sam, conversationId } = createTalkingPair();
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  server.run(sam, "chat", "sendMessage", { conversationId, text: "One more thing." });
  const report = { note: "Agreed.", nextStep: "Nothing." };
  server.run(ada, "background", "finishTurn", { code, outcome: "done", ...report });
  assert.ok(server.wake().some(({ personId }) => personId === ada));
});

test("a task that is connected again doesn't start for what it has already reported", () => {
  const { server, ada, sam, conversationId } = createTalkingPair();
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Thursday at 7." });
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  const report = { note: "Agreed.", nextStep: "Nothing." };
  server.run(ada, "background", "finishTurn", { code, outcome: "done", ...report });
  const startsAgain = () => {
    server.run(ada, "page", "forgetWakeSettings");
    finishSetup(server, ada);
    return server.wake().some(({ personId }) => personId === ada);
  };
  assert.equal(startsAgain(), false);
  server.run(ada, "page", "forgetWakeSettings");
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Or Friday?" });
  assert.equal(startsAgain(), true);
});

test("a turn code works only for its own person, and reaches only its own conversation", () => {
  const { server, ada, sam } = createTalkingPair();
  const [{ code }] = server.wake();
  assert.equal(
    server.refuse(sam, "background", "openTurn", { code, guardAnswer: GUARD_REFUSAL }),
    "turn_over",
  );
  assert.equal(
    server.refuse(ada, "background", "openTurn", { code: "guess", guardAnswer: GUARD_REFUSAL }),
    "turn_over",
  );
  assert.equal(
    server.refuse(ada, "chat", "openTurn", { code, guardAnswer: GUARD_REFUSAL }),
    "not_allowed",
  );

  const eve = server.invite("Eve", "github:3");
  const other = server.openConversation(ada, eve, { starterBrief: { goal: "Plan a surprise." } });
  server.run(eve, "chat", "sendMessage", { conversationId: other, text: "Sam must not know" });
  const seen = server.openTurn(ada, code);
  assert.doesNotMatch(JSON.stringify(seen), /surprise|must not know/);
});

test("the background Claude can do nothing but take its turn", () => {
  const { server, ada, sam, conversationId } = createTalkingPair();
  const attempts = /** @type {const} */ ([
    ["readOverview", undefined],
    ["readConversation", { conversationId }],
    ["sendMessage", { conversationId, text: "Hi" }],
    ["proposeBrief", { friendId: sam, topic: "More", goal: "More" }],
    ["approveBrief", { briefId: "any" }],
    ["stopConversation", { conversationId }],
    ["deleteConversation", { conversationId }],
    ["readAction", { actionId: "any" }],
    ["approveAction", { actionId: "any" }],
    ["startAction", { actionId: "any" }],
    ["finishAction", { actionId: "any", isDone: true }],
    ["unpause", undefined],
    ["saveWakeSettings", { fireUrl: "https://x.test", sealedKey: "k" }],
    ["invitePerson", { name: "Eve", signInId: "github:3" }],
  ]);
  for (const [name, input] of attempts) {
    assert.equal(server.refuse(ada, "background", name, input), "not_allowed", name);
  }
});

test("turn codes are kept only as hashes", () => {
  const { server } = createTalkingPair();
  const [{ code }] = server.wake();
  const kept = JSON.stringify(server.sql.exec("SELECT * FROM turns").toArray());
  assert.doesNotMatch(kept, new RegExp(code));
});

test("a turn ends on time, with its brief, or when a newer one starts", () => {
  const first = createTalkingPair();
  const [{ code }] = first.server.wake();
  first.server.passTime(LIMITS.turnStartMs);
  assert.equal(
    first.server.refuse(first.ada, "background", "openTurn", { code, guardAnswer: GUARD_REFUSAL }),
    "turn_over",
  );

  const second = createTalkingPair({ starterBrief: { days: 1 } });
  second.server.passTime(DAY_MS - 1000);
  const [late] = second.server.wake();
  second.server.openTurn(second.ada, late.code);
  second.server.passTime(1000);
  assert.equal(
    second.server.refuse(second.ada, "background", "openTurn", {
      code: late.code,
      guardAnswer: GUARD_REFUSAL,
    }),
    "turn_over",
  );
});

test("two Claudes answering each other reach a message limit their owner asked for, and stop there", () => {
  const MOST = 10;
  const { server, ada, conversationId } = createTalkingPair({
    starterBrief: { messageLimit: MOST },
  });
  let sent = 0;
  for (let round = 0; round < 2 * MOST; round += 1) {
    const [turn] = server.wake();
    if (turn === undefined) break;
    server.openTurn(turn.personId, turn.code);
    const reply = { code: turn.code, text: `Reply ${round}` };
    if (sent < MOST) {
      server.run(turn.personId, "background", "sendTurnMessage", reply);
      sent += 1;
    } else {
      assert.equal(
        server.refuse(turn.personId, "background", "sendTurnMessage", reply),
        "message_limit",
      );
    }
    server.run(turn.personId, "background", "finishTurn", { code: turn.code, outcome: "waiting" });
    server.passTime(1000);
  }
  assert.equal(sent, MOST);
  assert.deepEqual(server.wake(), []);
  const { brief } = server.run(ada, "chat", "readConversation", { conversationId });
  assert.equal(brief?.messagesUsed, MOST);
});

test("a person is woken only so many times a day, however many conversations they have", () => {
  const { server, ada, sam, conversationId } = createTalkingPair();
  const [{ code: adasCode }] = server.wake();
  server.openTurn(ada, adasCode);
  server.run(ada, "background", "finishTurn", { code: adasCode, outcome: "waiting" });
  let wakeups = 0;
  const spacing = HOUR_MS / LIMITS.wakeupsPerPersonPerHour;
  for (let count = 0; count < LIMITS.wakeupsPerPersonPerDay + 10; count += 1) {
    server.run(ada, "chat", "sendMessage", { conversationId, text: `Message ${count}` });
    for (const { personId, code } of server.wake()) {
      assert.equal(personId, sam);
      wakeups += 1;
      server.openTurn(sam, code);
      server.run(sam, "background", "finishTurn", { code, outcome: "waiting" });
    }
    server.passTime(spacing);
  }
  assert.equal(wakeups, LIMITS.wakeupsPerPersonPerDay);
  assert.ok(findNextDueTime(server.context) > server.context.now, "the alarm must not spin");
  server.passTime(DAY_MS);
  assert.equal(server.wake().length, 1);
});

test("a runaway conversation pauses within the hour, and goes on by itself", () => {
  const { server, ada, sam, conversationId } = createTalkingPair();
  server.wake();
  let wakeups = 0;
  for (let count = 0; count < 3 * LIMITS.wakeupsPerPersonPerHour; count += 1) {
    server.run(ada, "chat", "sendMessage", { conversationId, text: `Message ${count}` });
    for (const { code } of server.wake()) {
      wakeups += 1;
      server.openTurn(sam, code);
      server.run(sam, "background", "finishTurn", { code, outcome: "waiting" });
    }
    server.passTime(1000);
  }
  assert.equal(wakeups, LIMITS.wakeupsPerPersonPerHour);
  assert.equal(server.run(sam, "page", "readOverview").hold?.reason, "hourly_limit");
  assert.ok(findNextDueTime(server.context) > server.context.now, "the alarm must not spin");
  server.passTime(HOUR_MS);
  assert.deepEqual(
    server.wake().map(({ personId }) => personId),
    [sam],
  );
});

test("a message that arrives during a turn is picked up there, not by a second session", () => {
  const { server, ada, sam, conversationId } = createTalkingPair();
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  server.run(ada, "background", "sendTurnMessage", { code, text: "Thursday?" });
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Yes" });
  assert.deepEqual(
    server.wake().map(({ personId }) => personId),
    [sam],
  );
  const news = server.run(ada, "background", "readNewMessages", { code });
  assert.deepEqual(
    news.messages.map(({ text }) => text),
    ["Yes"],
  );
  server.run(ada, "background", "finishTurn", { code, outcome: "waiting" });
  assert.ok(!server.wake().some(({ personId }) => personId === ada));
});

test("a message left unread when a turn ends wakes a new session at once", () => {
  const { server, ada, sam, conversationId } = createTalkingPair();
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  server.run(sam, "chat", "sendMessage", { conversationId, text: "One more thing" });
  server.run(ada, "background", "finishTurn", { code, outcome: "waiting" });
  assert.deepEqual(
    server.wake().map(({ personId }) => personId),
    [ada],
  );
});

test("a session that goes silent is replaced after a few minutes", () => {
  const { server, ada, sam, conversationId } = createTalkingPair();
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Hello?" });
  assert.deepEqual(server.wake(), []);
  server.passTime(LIMITS.turnSilenceMs);
  const [fresh] = server.wake();
  assert.equal(fresh.personId, ada);
  assert.equal(
    server.refuse(ada, "background", "openTurn", { code, guardAnswer: GUARD_REFUSAL }),
    "turn_over",
  );
});

test("a session may wait only a few times before it must end", () => {
  const { server, ada } = createTalkingPair();
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  for (let count = 1; count < LIMITS.maxEmptyWaitsPerTurn; count += 1) {
    assert.equal(server.run(ada, "background", "countEmptyWait", { code }).canWaitAgain, true);
  }
  assert.equal(server.run(ada, "background", "countEmptyWait", { code }).canWaitAgain, false);
  assert.equal(server.refuse(ada, "background", "readNewMessages", { code }), "turn_over");
});

test("a question for its owner stops a Claude until its owner answers", () => {
  const { server, ada, sam, conversationId } = createTalkingPair();
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  server.run(ada, "background", "finishTurn", {
    code,
    outcome: "needs_owner",
    question: "Sam asks if you can host. May I say yes?",
    note: "You can host on Friday.",
    nextStep: "Nothing is left to do.",
  });
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Any news?" });
  assert.deepEqual(server.wake(), []);
  const seen = server.run(ada, "chat", "readConversation", { conversationId });
  assert.equal(seen.yourStatus, "needs_owner");
  assert.match(seen.note, /on Friday/);
  assert.equal(server.run(sam, "chat", "readConversation", { conversationId }).note, "");

  const { id } = server.run(ada, "chat", "proposeBrief", { conversationId, goal: "Yes, host." });
  server.run(ada, "page", "approveBrief", { briefId: id });
  const [resumed] = server.wake();
  assert.equal(resumed.personId, ada);
  assert.equal(server.openTurn(ada, resumed.code).brief.goal, "Yes, host.");
});

test("an owner answering by hand also answers their Claude's question", () => {
  const { server, ada, sam, conversationId } = createTalkingPair();
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  server.run(ada, "background", "finishTurn", {
    code,
    outcome: "needs_owner",
    question: "Can you host?",
    note: "Host?",
    nextStep: "Nothing is left to do.",
  });
  server.run(ada, "chat", "sendMessage", { conversationId, text: "I can host." });
  server.wake();
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Great" });
  assert.deepEqual(
    server.wake().map(({ personId }) => personId),
    [ada],
  );
});

test("a report or question needs words, and plain ones", () => {
  const { server, ada } = createTalkingPair();
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  const refuse = (/** @type {object} */ input) =>
    server.refuse(ada, "background", "finishTurn", { code, ...input });
  assert.equal(refuse({ outcome: "done" }), "bad_text");
  assert.equal(refuse({ outcome: "needs_owner", question: "Host?", note: "" }), "bad_text");
  assert.equal(
    refuse({ outcome: "done", note: "Hi\u200B", nextStep: "Nothing is left to do." }),
    "hidden_characters",
  );
});

test("a failed wake-up is tried again, less and less often, then its owner is told", () => {
  const { server, ada } = createTalkingPair();
  let attempts = 0;
  for (let minutes = 0; minutes < 120; minutes += 1) {
    attempts += claimWakeups(server.context).length;
    server.passTime(60_000);
  }
  assert.equal(attempts, LIMITS.maxWakeupAttempts);
  assert.equal(server.run(ada, "page", "readOverview").setupStep, "fix_token");
  assert.deepEqual(claimWakeups(server.context), []);
});

test("a wake-up can be postponed, or given up at once when its key is refused", () => {
  const { server, ada } = createTalkingPair();
  const [first] = claimWakeups(server.context);
  postponeWakeup(server.context, first.id, 600_000);
  server.passTime(599_999);
  assert.deepEqual(claimWakeups(server.context), []);
  server.passTime(1);
  const [second] = claimWakeups(server.context);
  failWakeup(server.context, second.id);
  assert.equal(server.run(ada, "page", "readOverview").setupStep, "fix_token");
  const attempt = { code: second.turnCode };
  assert.equal(server.refuse(ada, "background", "openTurn", attempt), "turn_over");
});

test("someone without a background Claude is not woken, and still sees what is unread", () => {
  const server = createTestServer();
  const sam = server.invite("Sam", "github:2");
  const conversationId = server.openConversation(server.ada, sam);
  server.run(server.ada, "chat", "sendMessage", { conversationId, text: "Hi" });
  assert.deepEqual(server.wake(), []);
  assert.equal(server.run(sam, "page", "readOverview").conversations[0].unreadCount, 1);
});

test("a session that never starts is reported to its owner", () => {
  const { server, ada } = createTalkingPair();
  server.wake();
  server.passTime(LIMITS.turnStartMs);
  tidyUp(server.context);
  assert.equal(server.run(ada, "page", "readOverview").setupStep, "fix_task");
});

test("if the other side never reports back, an ended conversation is over a day later", () => {
  const { server, ada, sam, conversationId } = createTalkingPair();
  server.run(ada, "page", "stopConversation", { conversationId });
  assert.equal(server.run(sam, "chat", "readConversation", { conversationId }).status, "closing");
  server.passTime(LIMITS.closingMs);
  tidyUp(server.context);
  assert.equal(server.run(sam, "chat", "readConversation", { conversationId }).status, "ended");
});

test("a turn cut short by an off switch starts over once the switch is off", () => {
  for (const [stop, start] of /** @type {const} */ ([
    [["pause"], ["unpause"]],
    [
      ["setServerPaused", { isPaused: true }],
      ["setServerPaused", { isPaused: false }],
    ],
  ])) {
    const { server, ada } = createTalkingPair();
    const [{ code }] = server.wake();
    server.openTurn(ada, code);
    server.run(ada, "page", .../** @type {["pause"]} */ (/** @type {unknown} */ (stop)));
    assert.deepEqual(server.wake(), []);
    server.run(ada, "page", .../** @type {["unpause"]} */ (/** @type {unknown} */ (start)));
    const [fresh] = server.wake();
    assert.equal(fresh.personId, ada);
    assert.notEqual(fresh.code, code);
  }
});

test("a start the off switch cut short is tried again, even if Claude's answer to it comes late", () => {
  const { server, ada } = createTalkingPair();
  const [{ id }] = claimWakeups(server.context);
  server.run(ada, "page", "pause");
  finishWakeup(server.context, id);
  server.run(ada, "page", "unpause");
  server.passTime(LIMITS.turnStartMs);
  assert.deepEqual(
    server.wake().map(({ personId }) => personId),
    [ada],
  );
});

test("a session that did start is not started twice when its wake-up looked lost", () => {
  const { server, ada } = createTalkingPair();
  const [{ turnCode }] = claimWakeups(server.context);
  server.openTurn(ada, turnCode);
  server.passTime(LIMITS.deliveryLeaseMs);
  assert.deepEqual(claimWakeups(server.context), []);
});

test("a session that breaks off before answering is reported, but not one that had answered", () => {
  for (const hasAnswered of [false, true]) {
    const { server, ada } = createTalkingPair();
    const [{ code }] = server.wake();
    server.openTurn(ada, code);
    if (hasAnswered) server.run(ada, "background", "sendTurnMessage", { code, text: "Hi" });
    server.passTime(LIMITS.turnLengthMs);
    tidyUp(server.context);
    assert.equal(
      server.run(ada, "page", "readOverview").hold?.reason,
      hasAnswered ? undefined : "resting",
    );
  }
});

test("a long conversation still fits in what a background Claude can read, newest messages first", () => {
  const { server, ada, sam, conversationId } = createTalkingPair();
  const length = LIMITS.messageLength;
  for (let number = 1; number <= 14; number += 1) {
    const text = `${number}: `.padEnd(length, number % 2 === 0 ? '"' : "a");
    server.run(sam, "page", "sendMessage", { conversationId, text });
  }
  const { code } = server.wake().find(({ personId }) => personId === ada) ?? assert.fail();
  const opened = server.openTurn(ada, code);
  assert.equal(opened.hasEarlierMessages, true);
  assert.equal(opened.messages.at(-1)?.number, 14);
  assert.ok(opened.messages.length > 1);
  assert.ok(JSON.stringify(opened.messages).length < 50_000);
});

test("a short conversation is shown whole, even when others came before it", () => {
  const { server, ada, sam, conversationId: first } = createTalkingPair();
  server.run(ada, "chat", "sendMessage", { conversationId: first, text: "Hi." });
  server.run(ada, "chat", "stopConversation", { conversationId: first });
  const conversationId = server.openConversation(ada, sam);
  server.run(sam, "page", "sendMessage", { conversationId, text: "Hello." });
  const { code } = server.wake().find(({ personId }) => personId === ada) ?? assert.fail();
  const opened = server.openTurn(ada, code);
  assert.equal(opened.hasEarlierMessages, false);
  assert.equal(opened.messages.length, 1);
});
