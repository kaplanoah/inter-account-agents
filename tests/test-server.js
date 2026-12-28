import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";

import { writeCheckRefusal } from "../worker/src/core/guard.js";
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
  /** @type {Map<string, Buffer>} */
  const keys = new Map();
  const context = {
    ...storage,
    now: START,
    findKey: (/** @type {string} */ id) => keys.get(id) ?? null,
    newConversationId: "",
  };
  // Every operation could start a conversation, so each finds a new key ready, as in the store.
  const makeKey = () => {
    context.newConversationId = randomUUID();
    keys.set(context.newConversationId, randomBytes(32));
  };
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
    keys,
    sql: storage.sql,
    ada: join("github:1"),
    join,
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
      makeKey();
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
      makeKey();
      const answer = /** @type {Function} */ (runOperation)(
        context,
        { personId, via },
        name,
        input,
      );
      if (answer.isAllowed) assert.fail(`${name} was allowed`);
      return answer.code;
    },
    /**
     * What the guard answers a session that does what open_turn first asks.
     * @param {string} personId
     * @param {string} code
     */
    tryLockedTool: (personId, code) =>
      writeCheckRefusal(server.run(personId, "background", "startGuardCheck", { code }).value),
    /**
     * Opens a turn the way a session with locked tools does.
     * @param {string} personId
     * @param {string} code
     */
    openTurn: (personId, code) => {
      const turn = server.run(personId, "background", "openTurn", {
        code,
        guardAnswer: server.tryLockedTool(personId, code),
      });
      assert.ok(turn);
      return turn;
    },
    /** @param {string} name @param {string} signInId */
    invite: (name, signInId) => {
      server.run(server.ada, "page", "invitePerson", { name, signInId, username: name });
      return join(signInId);
    },
    /**
     * Drafts a conversation with the key that is already prepared, rather than a new one.
     * @param {string} starter
     * @param {string} friend
     */
    propose: (starter, friend) => {
      const answer = runOperation(context, { personId: starter, via: "chat" }, "proposeBrief", {
        friendId: friend,
        topic: "Dinner this week",
        goal: "Agree on a time and place.",
      });
      if (!answer.isAllowed) assert.fail(answer.message);
      return { conversationId: answer.value.conversationId };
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
      for (const door of /** @type {const} */ (["chat", "background"])) {
        server.run(personId, "page", "saveConnection", { door });
      }
      server.run(personId, "page", "saveWakeSettings", {
        fireUrl: "https://x.test",
        sealedKey: "k",
      });
    },
    /** Wakes whoever is due, as the alarm would, and gives each session's turn code. */
    wake: () => {
      const claimed = claimWakeups(context);
      for (const { id } of claimed) finishWakeup(context, id);
      return claimed.map(({ personId, turnCode }) => ({ personId, code: turnCode }));
    },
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
  server.connectBackground(personId);
  const { turnCode: code } = server.run(personId, "page", "startTaskTest");
  server.run(personId, "background", "answerTaskTest", {
    code,
    guardAnswer: server.tryLockedTool(personId, code),
  });
}
