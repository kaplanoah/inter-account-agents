import test from "node:test";
import assert from "node:assert/strict";
import { GUARD_REFUSAL } from "../worker/src/core/guard.js";
import { tidyUp } from "../worker/src/core/housekeeping.js";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { startTurn } from "../worker/src/core/turn-codes.js";
import { createTestServer, finishSetup } from "./test-server.js";
import { createTestWebsite } from "./test-website.js";

const QUESTION = "Sam asks which books you have by Le Guin. What should I say?";

/** Ada's background Claude has a turn open with Sam. @param {object} [starterBrief] */
function openAdasTurn(starterBrief = {}) {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  for (const personId of [ada, sam]) finishSetup(server, personId);
  const conversationId = server.openConversation(ada, sam, { starterBrief });
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  const finish = { code, outcome: /** @type {const} */ ("needs_owner"), note: "N", nextStep: "S" };
  const ask = (question = QUESTION) =>
    server.run(ada, "background", "finishTurn", { ...finish, question });
  const refuseQuestion = (/** @type {unknown} */ question) =>
    server.refuse(ada, "background", "finishTurn", { ...finish, question });
  const reply = (ownerAnswer = "Only The Dispossessed.") =>
    server.run(ada, "background", "openTurn", {
      code,
      guardAnswer: server.tryLockedTool(ada, code),
      ownerAnswer,
    });
  const readSide = (personId = ada) =>
    server.run(personId, "page", "readConversation", { conversationId });
  return { server, ada, sam, conversationId, code, ask, refuseQuestion, reply, readSide };
}

/** The same, once it has asked. @param {object} [starterBrief] */
function askAda(starterBrief) {
  const pair = openAdasTurn(starterBrief);
  pair.ask();
  const refuseReply = (code = pair.code, personId = pair.ada) =>
    pair.server.refuse(personId, "background", "startGuardCheck", { code });
  return { ...pair, refuseReply };
}

test("an owner's reply in the chat that asked lets that Claude go on", () => {
  const { server, ada, sam, conversationId, code, reply, readSide } = askAda();
  const { state, question } = readSide();
  assert.equal(state, "question");
  assert.equal(question?.text, QUESTION);
  assert.equal(question.canReplyThere, true);

  server.passTime(LIMITS.turnLengthMs * 2);
  const turn = reply();
  assert.deepEqual(
    turn?.ownerAnswers.map(({ question: asked, text }) => [asked, text]),
    [[QUESTION, "Only The Dispossessed."]],
  );
  assert.equal(readSide().state, "going");
  assert.equal(readSide().question, null);
  server.run(ada, "background", "sendTurnMessage", { code, text: "Ada has The Dispossessed." });
  server.run(ada, "background", "finishTurn", { code, outcome: "waiting" });

  // The other side sees the message, never the question or the answer as Ada wrote it.
  const theirs = server.run(sam, "chat", "readConversation", { conversationId });
  assert.equal(theirs.messages[0].text, "Ada has The Dispossessed.");
  assert.equal(theirs.question, null);
  assert.deepEqual(theirs.claimedAnswers, []);

  // A later session knows what was answered, and nothing else is asleep.
  server.wake();
  server.run(sam, "chat", "sendMessage", { conversationId, text: "And by Butler?" });
  const next = server.wake().find(({ personId }) => personId === ada);
  assert.equal(server.openTurn(ada, next?.code ?? "").ownerAnswers.length, 1);
});

test("a reply wakes only the Claude that asked, once, and never without an answer", () => {
  const { server, ada, sam, code, reply, refuseReply, readSide } = askAda();
  assert.equal(refuseReply(code, sam), "turn_over");
  assert.equal(refuseReply("guess"), "turn_over");
  for (const name of /** @type {const} */ (["sendTurnMessage", "readNewMessages", "finishTurn"])) {
    const input = { code, text: "Hi", outcome: "waiting" };
    assert.equal(server.refuse(ada, "background", name, input), "turn_over", name);
  }
  const guardAnswer = server.tryLockedTool(ada, code);
  const open = (/** @type {object} */ input) =>
    server.refuse(ada, "background", "openTurn", { code, guardAnswer, ...input });
  assert.equal(open({}), "no_answer");
  assert.equal(open({ ownerAnswer: " " }), "bad_text");
  assert.equal(open({ ownerAnswer: `It is ghp_${"a1".repeat(18)}` }), "holds_key");
  assert.equal(open({ ownerAnswer: "x".repeat(LIMITS.messageLength + 1) }), "too_long");
  assert.equal(readSide().state, "question");

  reply();
  server.run(ada, "background", "finishTurn", { code, outcome: "waiting" });
  assert.equal(refuseReply(), "turn_over");
});

test("a Claude can ask again after an answer, in the same chat", () => {
  const { ask, reply, readSide } = askAda();
  reply("Which edition?");
  ask("Sam means any edition. Which ones do you have?");
  assert.equal(readSide().question?.text, "Sam means any edition. Which ones do you have?");
  assert.equal(reply("The first.")?.ownerAnswers.length, 2);
});

test("a Claude whose tools aren't locked can't bring an answer", () => {
  const { server, ada, code, refuseReply, readSide } = askAda();
  server.tryLockedTool(ada, code);
  const answer = { code, guardAnswer: GUARD_REFUSAL, ownerAnswer: "Yes." };
  assert.equal(server.run(ada, "background", "openTurn", answer), null);
  assert.deepEqual(readSide().claimedAnswers, []);
  assert.equal(readSide().question?.text, QUESTION);
  assert.equal(refuseReply(), "turn_over");
});

test("a reply in that chat works for a day, and never past the brief", () => {
  const day = askAda();
  day.server.passTime(LIMITS.questionSleepMs - 1);
  day.server.tryLockedTool(day.ada, day.code);
  day.server.passTime(1);
  assert.equal(day.refuseReply(), "turn_over");
  assert.equal(day.readSide().question?.canReplyThere, false);

  const brief = openAdasTurn({ days: 1 });
  brief.server.passTime(LIMITS.turnLengthMs / 2);
  brief.ask();
  brief.server.passTime(DAY_MS - LIMITS.turnLengthMs / 2);
  assert.equal(brief.readSide().question?.canReplyThere, false);
  const input = { code: brief.code };
  assert.equal(brief.server.refuse(brief.ada, "background", "startGuardCheck", input), "turn_over");
});

test("replies count toward the daily limit", () => {
  const { server, ada, code, readSide } = askAda();
  for (let count = 0; count < LIMITS.wakeupsPerPersonPerDay; count += 1) {
    server.sql.exec(
      "INSERT INTO wakeup_counts (person_id, sent_at) VALUES (?, ?)",
      ada,
      server.context.now,
    );
  }
  const input = { code, guardAnswer: server.tryLockedTool(ada, code), ownerAnswer: "Yes." };
  assert.equal(server.refuse(ada, "background", "openTurn", input), "daily_limit");
  assert.equal(readSide().state, "question");
});

test("whatever stops a Claude also ends its wait for a reply", () => {
  /** @type {Record<string, (pair: ReturnType<typeof askAda>) => void>} */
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
    "the other person ending it": ({ server, sam, conversationId }) => {
      server.run(sam, "page", "stopConversation", { conversationId });
      server.passTime(LIMITS.closingMs);
      tidyUp(server.context);
    },
    "a newer turn": ({ server, ada, conversationId }) =>
      startTurn(server.context, ada, conversationId),
    "removing the background Claude": ({ server, ada }) =>
      server.run(ada, "page", "forgetWakeSettings"),
    "disconnecting everything": ({ server, ada }) => server.run(ada, "page", "forgetConnections"),
    "starting setup again": ({ server, ada }) => server.run(ada, "page", "startSetupAgain"),
    "removing the other person": ({ server, ada, sam }) =>
      server.run(ada, "page", "removePerson", { personId: sam }),
    "a new brief": ({ server, ada, conversationId }) => {
      const { id } = server.run(ada, "chat", "proposeBrief", { conversationId, goal: "Go on." });
      server.run(ada, "page", "approveBrief", { briefId: id });
    },
    "an answer from another chat": ({ server, ada, conversationId }) =>
      server.run(ada, "chat", "sendMessage", { conversationId, text: "One." }),
  };
  for (const [name, stop] of Object.entries(stops)) {
    const pair = askAda();
    stop(pair);
    pair.refuseReply();
    const asleep = pair.server.sql.exec("SELECT 1 FROM questions WHERE code_hash IS NOT NULL");
    assert.deepEqual(asleep.toArray(), [], name);
  }
});

test("a question is answered once, whichever chat comes first", () => {
  const elsewhere = askAda();
  const { conversationId } = elsewhere;
  const questionId = elsewhere.readSide().question?.id;
  const message = { conversationId, text: "One.", questionId };
  elsewhere.server.run(elsewhere.ada, "chat", "sendMessage", message);
  assert.equal(elsewhere.readSide().question, null);
  assert.equal(
    elsewhere.server.refuse(elsewhere.ada, "chat", "sendMessage", { ...message, text: "Two." }),
    "already_answered",
  );

  const here = askAda();
  const late = { conversationId: here.conversationId, text: "One." };
  const lateId = here.readSide().question?.id;
  here.reply();
  assert.equal(
    here.server.refuse(here.ada, "chat", "sendMessage", { ...late, questionId: lateId }),
    "already_answered",
  );
  here.server.run(here.ada, "chat", "sendMessage", late);
});

test("nobody answers someone else's question", () => {
  const { server, sam, conversationId, readSide } = askAda();
  const questionId = readSide().question?.id;
  const message = { conversationId, text: "One.", questionId };
  assert.equal(server.refuse(sam, "chat", "sendMessage", message), "already_answered");
  server.run(sam, "chat", "sendMessage", { conversationId, text: "Any news?" });
  assert.equal(readSide().question?.text, QUESTION);
});

test("a question fits a notification, which the lock would refuse otherwise", () => {
  const { refuseQuestion, ask } = openAdasTurn();
  for (const question of [
    undefined,
    "",
    "Two\nlines",
    "See example.com now",
    "Is it a_b.example?",
  ]) {
    assert.equal(refuseQuestion(question), "bad_text", String(question));
  }
  assert.equal(refuseQuestion("Family \u{1F469}\u200D\u{1F4BB}?"), "bad_text");
  assert.equal(refuseQuestion(`Is it ghp_${"a1".repeat(18)}?`), "holds_key");
  assert.equal(refuseQuestion("Hidden\u200B?"), "hidden_characters");
  assert.equal(refuseQuestion("x".repeat(LIMITS.questionLength + 1)), "too_long");
  ask("x".repeat(LIMITS.questionLength));
});

test("answers from an earlier brief don't come along", () => {
  const { server, ada, conversationId, code, reply } = askAda();
  reply();
  server.run(ada, "background", "finishTurn", { code, outcome: "waiting" });
  const { id } = server.run(ada, "chat", "proposeBrief", { conversationId, goal: "Start over." });
  server.run(ada, "page", "approveBrief", { briefId: id });
  const [next] = server.wake();
  assert.deepEqual(server.openTurn(ada, next.code).ownerAnswers, []);
});

test("the website shows the question, and what a Claude says you answered", async () => {
  const { server, browse, ada, join } = createTestWebsite();
  const sam = join("Sam", "github:2");
  for (const { personId } of [ada, sam]) finishSetup(server, personId);
  const conversationId = server.openConversation(ada.personId, sam.personId);
  const [{ code }] = server.wake();
  server.openTurn(ada.personId, code);
  server.run(ada.personId, "background", "finishTurn", {
    code,
    outcome: "needs_owner",
    question: "Is <b>one</b> book enough?",
    note: "N",
    nextStep: "S",
  });
  const show = async (person = ada) =>
    (await browse(person, `/conversations/${conversationId}`)).text();
  assert.match(await show(), /Is &lt;b&gt;one&lt;\/b&gt; book enough/);
  assert.match(await show(), /Reply in the chat that notified you/);
  assert.doesNotMatch(await show(), /can't take the answer anymore/);
  assert.doesNotMatch(await show(sam), /book enough/);
  server.run(ada.personId, "background", "openTurn", {
    code,
    guardAnswer: server.tryLockedTool(ada.personId, code),
    ownerAnswer: "Yes, <i>one</i>.",
  });
  assert.match(await show(), /Your Claude says you answered: Yes, &lt;i&gt;one&lt;\/i&gt;\./);
  assert.doesNotMatch(await show(sam), /says you answered/);
});
