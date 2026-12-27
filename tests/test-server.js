import assert from "node:assert/strict";

import { acceptPrivacy, ensureHost, findPersonBySignIn } from "../worker/src/core/people.js";
import { createTables } from "../worker/src/core/schema.js";
import { claimWakeups, finishWakeup } from "../worker/src/core/wakeups.js";
import { runOperation } from "../worker/src/operations.js";
import { createFakeStorage } from "./fake-storage.js";

/**
 * @typedef {import("../worker/src/core/log.js").Actor} Actor
 * @typedef {import("../worker/src/core/log.js").Via} Via
 * @typedef {import("../worker/src/operations.js").OperationName} OperationName
 */

const START = Date.UTC(2027, 0, 4, 12);

/** The core with a clock the test moves, a host called Ada, and whoever the test invites. */
export function createTestServer() {
  const storage = createFakeStorage();
  const context = { ...storage, now: START };
  createTables(storage.sql);
  ensureHost(context, { signInId: "github:1", name: "Ada" });

  /** @param {string} signInId */
  const join = (signInId) => {
    const person = findPersonBySignIn(context, signInId);
    assert.ok(person);
    acceptPrivacy(context, { personId: person.id, via: "page" });
    return person.id;
  };

  const server = {
    context,
    sql: storage.sql,
    ada: join("github:1"),
    /** @param {number} milliseconds */
    passTime: (milliseconds) => {
      context.now += milliseconds;
    },
    /**
     * Runs an operation that must be allowed.
     * @template {OperationName} Name
     * @param {string} personId
     * @param {Via} via
     * @param {Name} name
     * @param {import("../worker/src/operations.js").OperationInput<Name>} input
     */
    run: (personId, via, name, ...input) => {
      const answer = runOperation(context, { personId, via }, name, ...input);
      if (!answer.isAllowed) assert.fail(`${name} was refused: ${answer.code}, ${answer.message}`);
      return answer.value;
    },
    /**
     * Runs an operation that must be refused, and gives the reason.
     * @param {string} personId
     * @param {Via} via
     * @param {OperationName} name
     * @param {any} [input]
     */
    refuse: (personId, via, name, input) => {
      const answer = /** @type {Function} */ (runOperation)(
        context,
        { personId, via },
        name,
        input,
      );
      if (answer.isAllowed) assert.fail(`${name} was allowed`);
      return answer.code;
    },
    /** @param {string} name @param {string} signInId */
    invite: (name, signInId) => {
      server.run(server.ada, "page", "invitePerson", { name, signInId, username: name });
      return join(signInId);
    },
    /**
     * @param {string} starter
     * @param {string} friend
     * @param {{ starterBrief?: object, friendBrief?: object }} [briefs]
     */
    openConversation: (starter, friend, { starterBrief = {}, friendBrief = {} } = {}) => {
      const first = server.run(starter, "chat", "proposeBrief", {
        friendId: friend,
        topic: "Dinner this week",
        goal: "Agree on a time and place.",
        ...starterBrief,
      });
      server.run(starter, "page", "approveBrief", { briefId: first.id });
      const second = server.run(friend, "chat", "proposeBrief", {
        conversationId: first.conversationId,
        goal: "Find an evening that suits me.",
        ...friendBrief,
      });
      server.run(friend, "page", "approveBrief", { briefId: second.id });
      return first.conversationId;
    },
    /** @param {string} personId */
    connectBackground: (personId) => {
      server.run(personId, "page", "saveWakeSettings", {
        fireUrl: "https://x.test",
        sealedKey: "k",
      });
      server.run(personId, "page", "saveAlertChannel", { channel: `alerts-${personId}` });
    },
    /** Wakes whoever is due, as the alarm would, and gives each session's turn code. */
    wake: () => {
      const claimed = claimWakeups(context);
      for (const { id } of claimed) finishWakeup(context, id);
      return claimed.map(({ personId, turnCode }) => ({ personId, code: turnCode }));
    },
    /** @param {string} personId */
    listAlerts: (personId) =>
      storage.sql
        .exec("SELECT kind FROM alerts WHERE person_id = ? ORDER BY kind", personId)
        .toArray()
        .map(({ kind }) => kind),
    listActions: () =>
      storage.sql
        .exec("SELECT action FROM log ORDER BY number")
        .toArray()
        .map(({ action }) => action),
  };
  return server;
}

/**
 * Connects everything, and has the background task answer its test.
 * @param {ReturnType<typeof createTestServer>} server
 * @param {string} personId
 */
export function finishSetup(server, personId) {
  for (const door of /** @type {const} */ (["chat", "background"])) {
    server.run(personId, "page", "saveConnection", { door });
  }
  server.connectBackground(personId);
  const { turnCode: code } = server.run(personId, "page", "startTaskTest");
  server.run(personId, "background", "answerTaskTest", { code });
}
