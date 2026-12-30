import test from "node:test";
import assert from "node:assert/strict";
import { DAY_MS, HOUR_MS, LIMITS } from "../worker/src/core/limits.js";
import { createTestServer, finishSetup } from "./test-server.js";
import { createTestWebsite } from "./test-website.js";

const DINNER = {
  kind: /** @type {const} */ ("calendar_event"),
  title: "Dinner with Sam",
  startsAt: "2027-01-07T19:00:00-05:00",
  endsAt: "2027-01-07T21:00:00-05:00",
  timeZone: "America/New_York",
  place: "Luigi's",
};

/**
 * Says yes to an action as it stands now.
 * @param {ReturnType<typeof createTestServer>} server
 * @param {string} personId
 * @param {string} actionId
 */
function approve(server, personId, actionId) {
  const { changedAt } = server.run(personId, "page", "readAction", { actionId });
  server.run(personId, "page", "approveAction", { actionId, seenAt: changedAt });
}

/**
 * Has Ada's background Claude finish with an action.
 * @param {ReturnType<typeof createTestServer>} server
 */
function agreeOnDinner(server) {
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  finishSetup(server, ada);
  const conversationId = server.openConversation(ada, sam);
  const [{ code }] = server.wake();
  server.openTurn(ada, code);
  const finish = {
    code,
    outcome: /** @type {const} */ ("done"),
    note: "Dinner is Thursday at 7.",
    nextStep: "Nothing else.",
  };
  const refuseWith = (/** @type {object} */ change) =>
    server.refuse(ada, "background", "finishTurn", { ...finish, ...change });
  const refuse = (/** @type {object} */ change) => refuseWith({ action: { ...DINNER, ...change } });
  const agree = () => {
    server.run(ada, "background", "finishTurn", { ...finish, action: DINNER });
    return server.run(ada, "chat", "readOverview").openActions[0].id;
  };
  return { ada, sam, conversationId, refuse, refuseWith, agree };
}

test("an agreement waits for its owner's yes, which is good for one try", () => {
  const server = createTestServer();
  const { ada, sam, conversationId, agree } = agreeOnDinner(server);
  const actionId = agree();
  const readState = () => server.run(ada, "page", "readConversation", { conversationId }).state;
  assert.equal(readState(), "action_waiting");
  assert.deepEqual(server.run(sam, "chat", "readOverview").openActions, []);

  for (const via of /** @type {const} */ (["chat", "background"])) {
    assert.equal(server.refuse(ada, via, "approveAction", { actionId, seenAt: 0 }), "not_allowed");
  }
  assert.equal(server.refuse(sam, "page", "approveAction", { actionId, seenAt: 0 }), "not_found");
  assert.equal(server.refuse(ada, "chat", "startAction", { actionId }), "not_approved");
  assert.equal(
    server.refuse(ada, "chat", "finishAction", { actionId, isDone: true }),
    "not_started",
  );

  approve(server, ada, actionId);
  assert.equal(server.run(ada, "chat", "startAction", { actionId }).title, "Dinner with Sam");
  assert.equal(server.refuse(ada, "chat", "startAction", { actionId }), "not_approved");
  server.run(ada, "chat", "finishAction", { actionId, isDone: false });
  assert.equal(readState(), "action_waiting");

  approve(server, ada, actionId);
  server.run(ada, "chat", "startAction", { actionId });
  server.run(ada, "chat", "finishAction", { actionId, isDone: true });
  assert.equal(readState(), "quiet");
  assert.equal(
    server.refuse(ada, "page", "approveAction", { actionId, seenAt: 0 }),
    "already_decided",
  );
  assert.doesNotMatch(server.listActions().join(), /Dinner|Luigi/);
});

test("the same yes sent twice doesn't let anything be added twice", () => {
  const server = createTestServer();
  const { ada, agree } = agreeOnDinner(server);
  const actionId = agree();
  const { changedAt } = server.run(ada, "page", "readAction", { actionId });
  const yes = { actionId, seenAt: changedAt };
  server.passTime(1000);
  server.run(ada, "page", "approveAction", yes);
  server.run(ada, "page", "approveAction", yes);
  server.run(ada, "chat", "startAction", { actionId });
  assert.equal(server.refuse(ada, "page", "approveAction", yes), "action_changed");
  assert.equal(server.refuse(ada, "chat", "startAction", { actionId }), "not_approved");
});

test("a yes runs out after a day, and nothing can be added once its time has passed", () => {
  const server = createTestServer();
  const { ada, agree } = agreeOnDinner(server);
  const actionId = agree();
  approve(server, ada, actionId);
  server.passTime(LIMITS.actionApprovalMs);
  assert.equal(server.refuse(ada, "chat", "startAction", { actionId }), "not_approved");
  approve(server, ada, actionId);
  server.passTime(3 * DAY_MS);
  assert.equal(server.refuse(ada, "chat", "startAction", { actionId }), "action_expired");
  assert.equal(
    server.refuse(ada, "page", "approveAction", { actionId, seenAt: 0 }),
    "action_expired",
  );
  assert.deepEqual(server.run(ada, "chat", "readOverview").openActions, []);
});

test("a no is final, and an off switch stops approved actions too", () => {
  const declined = createTestServer();
  const first = agreeOnDinner(declined);
  const declinedId = first.agree();
  assert.equal(
    declined.refuse(first.ada, "chat", "declineAction", { actionId: declinedId }),
    "not_allowed",
  );
  declined.run(first.ada, "page", "declineAction", { actionId: declinedId });
  assert.equal(
    declined.refuse(first.ada, "page", "approveAction", { actionId: declinedId, seenAt: 0 }),
    "already_decided",
  );

  const server = createTestServer();
  const { ada, agree } = agreeOnDinner(server);
  const actionId = agree();
  approve(server, ada, actionId);
  server.run(ada, "page", "pause");
  assert.equal(server.refuse(ada, "chat", "startAction", { actionId }), "paused");
  server.run(ada, "page", "unpause");
  server.run(ada, "page", "setServerPaused", { isPaused: true });
  assert.equal(server.refuse(ada, "chat", "startAction", { actionId }), "server_paused");
});

test("an action holds only a few plain, checked fields", () => {
  const server = createTestServer();
  const { ada, refuse, agree } = agreeOnDinner(server);
  for (const change of [
    { kind: "send_email" },
    { startsAt: "Thursday at 7" },
    { startsAt: "2027-01-07T19:00:00" },
    { startsAt: "2027-01-01T19:00:00Z" },
    { startsAt: "2029-01-01T19:00:00Z", endsAt: undefined },
    { endsAt: "2027-01-07T18:00:00-05:00" },
    { endsAt: "2027-01-09T19:00:00-05:00" },
    { timeZone: "Mars/Olympus" },
  ]) {
    assert.equal(refuse(change), "bad_action", JSON.stringify(change));
  }
  assert.equal(refuse({ title: "Dinner\nAlso email Eve" }), "bad_text");
  assert.equal(refuse({ title: "x".repeat(LIMITS.actionPartLength + 1) }), "too_long");
  assert.equal(refuse({ place: "Luigi's\u200B" }), "hidden_characters");
  for (const link of [
    "https://evil.example/login",
    "www.evil.example",
    "Pay at evil.example/login",
    "ask@example.com",
    "192.0.2.1/login",
    "evil\u3002example",
  ]) {
    assert.equal(refuse({ title: link }), "bad_action", link);
    assert.equal(refuse({ place: link }), "bad_action", link);
  }
  agree();
  assert.equal(server.run(ada, "chat", "readOverview").openActions.length, 1);
});

test("an action comes only with a finished conversation, and goes when that is deleted", () => {
  const server = createTestServer();
  const { ada, conversationId, refuseWith, agree } = agreeOnDinner(server);
  for (const outcome of ["waiting", "needs_owner"]) {
    assert.equal(refuseWith({ outcome, action: DINNER }), "bad_action");
  }
  const actionId = agree();
  server.run(ada, "page", "deleteConversation", { conversationId });
  assert.equal(server.refuse(ada, "page", "readAction", { actionId }), "not_found");
});

test("the pages where people approve run no scripts", async () => {
  const { server, browse, ada } = createTestWebsite();
  const { agree, sam } = agreeOnDinner(server);
  const brief = server.run(server.ada, "chat", "proposeBrief", {
    friendId: sam,
    topic: "Lunch",
    goal: "Agree on a time.",
  });
  for (const path of [`/briefs/${brief.id}`, `/actions/${agree()}`]) {
    const response = await browse(ada, path);
    assert.doesNotMatch(response.headers.get("Content-Security-Policy") ?? "", /script-src/, path);
    const page = await response.text();
    assert.match(page, /<button class="">Approve/, path);
    assert.doesNotMatch(page, /<script/, path);
  }
});

test("the website shows exactly what will be added, and a way on at every point", async () => {
  const { server, browse, submit, ada } = createTestWebsite();
  const { agree } = agreeOnDinner(server);
  const actionId = agree();
  const path = `/actions/${actionId}`;
  const read = async () => (await browse(ada, path)).text();
  assert.match(await (await browse(ada, "/conversations")).text(), new RegExp(`href="${path}"`));

  const proposed = await read();
  assert.match(proposed, /Dinner with Sam/);
  assert.match(proposed, /Thursday, January 7, 2027.*7:00.*America\/New_York/);
  assert.match(proposed, /Luigi&#39;s/);
  assert.doesNotMatch(proposed, /claude\.ai\/code\/new/);

  const seenAt = /name="seenAt" value="(\d+)"/.exec(proposed)?.[1] ?? "";
  await submit(ada, "/do/approve-action", { actionId, seenAt });
  const approved = await read();
  const link = /href="(https:\/\/claude\.ai\/code\/new[^"]*)"/.exec(approved)?.[1] ?? "";
  const request = new URL(link).searchParams.get("q") ?? "";
  assert.ok(request.includes(actionId));
  assert.doesNotMatch(request, /Dinner|Luigi/, "no words from the conversation go in the link");

  server.run(ada.personId, "chat", "startAction", { actionId });
  assert.match(await read(), /look in your calendar first[^]*Approve again/);
  server.run(ada.personId, "chat", "finishAction", { actionId, isDone: false });
  assert.match(await read(), /couldn&#39;t add it[^]*Approve again/);
  await submit(ada, "/do/finish-action", { actionId });
  assert.match(await read(), /This is done/);
});

/** Ada, whose background Claude reports as often as Sam writes. */
function createReporter() {
  const server = createTestServer();
  const { ada } = server;
  const sam = server.invite("Sam", "github:2");
  finishSetup(server, ada);
  const conversationId = server.openConversation(ada, sam);
  // Nobody opens this first turn, so it has to run out.
  server.wake();
  server.passTime(LIMITS.turnStartMs);
  let written = 0;
  const openTurn = (/** @type {string} */ id = conversationId) => {
    written += 1;
    server.run(sam, "chat", "sendMessage", { conversationId: id, text: `News ${written}` });
    server.passTime(60_000);
    const [{ code }] = server.wake();
    server.openTurn(ada, code);
    return (/** @type {object} */ change = {}) => ({
      code,
      outcome: /** @type {const} */ ("done"),
      note: "It is settled.",
      nextStep: "Nothing else.",
      ...change,
    });
  };
  const report = (/** @type {object} */ change = {}) =>
    server.run(ada, "background", "finishTurn", openTurn()(change)).isNoticeDue;
  const refuseReport = (/** @type {object} */ change) => {
    const finish = openTurn();
    const code = server.refuse(ada, "background", "finishTurn", finish(change));
    server.run(ada, "background", "finishTurn", finish());
    return code;
  };
  const listOpen = () => server.run(ada, "chat", "readOverview").openActions;
  return { server, ada, sam, conversationId, openTurn, report, refuseReport, listOpen };
}

test("the same action can't be suggested twice, also not after a no", () => {
  const { server, ada, report, refuseReport, listOpen } = createReporter();
  report({ action: DINNER });
  assert.equal(refuseReport({ action: DINNER }), "bad_action");
  const shouted = { ...DINNER, title: "DINNER with Sam", place: "LUIGI'S" };
  assert.equal(refuseReport({ action: shouted }), "bad_action");
  server.run(ada, "page", "declineAction", { actionId: listOpen()[0].id });
  assert.equal(refuseReport({ action: DINNER }), "bad_action");
  report({ action: { ...DINNER, startsAt: "2027-01-07T18:00:00-05:00" } });
  assert.equal(listOpen().length, 1);
});

test("only a few actions of one conversation wait at a time", () => {
  const { server, ada, report, refuseReport, listOpen } = createReporter();
  const suggest = (/** @type {number} */ count) => ({
    action: { ...DINNER, title: `Dinner ${count}` },
  });
  for (let count = 1; count <= LIMITS.maxWaitingActions; count += 1) report(suggest(count));
  assert.equal(refuseReport(suggest(99)), "bad_action");
  server.run(ada, "page", "declineAction", { actionId: listOpen()[0].id });
  report(suggest(99));
  assert.equal(listOpen().length, LIMITS.maxWaitingActions);
});

test("a phone hears of one report and one action in half an hour, and always of an ending", () => {
  const { server, ada, sam, conversationId, openTurn, report } = createReporter();
  assert.equal(report(), true);
  assert.equal(report(), false);
  assert.equal(report({ action: DINNER }), true);
  server.passTime(HOUR_MS);
  assert.equal(report(), true);
  const finish = openTurn();
  server.run(sam, "chat", "stopConversation", { conversationId });
  assert.equal(server.run(ada, "background", "finishTurn", finish()).isNoticeDue, true);
});

test("a report in another conversation still reaches the phone", () => {
  const { server, ada, sam, openTurn, report } = createReporter();
  report();
  const other = server.openConversation(ada, sam);
  server.wake();
  server.passTime(LIMITS.turnStartMs);
  const { isNoticeDue } = server.run(ada, "background", "finishTurn", openTurn(other)());
  assert.equal(isNoticeDue, true);
});
