import { DurableObject } from "cloudflare:workers";
import { findNextDueTime, tidyUp } from "./core/housekeeping.js";
import { claimInvitationNotices, recordNoticeResult } from "./core/invitation-notices.js";
import { askToJoin, readJoinLink, readJoinStatus } from "./core/join-requests.js";
import {
  acceptPrivacy,
  ensureHost,
  findPersonBySignIn,
  readHostName,
  saveUsername,
} from "./core/people.js";
import { LIMITS } from "./core/limits.js";
import { readLifeDays } from "./core/retention.js";
import { createTables } from "./core/schema.js";
import { claimWakeups, failWakeup, finishWakeup, postponeWakeup } from "./core/wakeups.js";
import { endWebSession, findWebSession, startWebSession } from "./core/web-sessions.js";
import { ConversationKeys } from "./conversation-keys.js";
import { sendWakeup } from "./delivery.js";
import { makeGitHubSignInId } from "./github-sign-in.js";
import { deleteUnusedKeys, loadKeys, prepareConversation } from "./key-upkeep.js";
import { deleteOldInstructionKeys } from "./link/instructions.js";
import { runHostStep, runOtherOwnerStep } from "./link/link-steps.js";
import { postponeLinkStarts, recordLinkStartResult } from "./link/link-starts.js";
import {
  claimDueLinkStarts,
  finishLinkChanges,
  receiveLinkMessage,
  sendDueLinkMessages,
} from "./link/link-upkeep.js";
import { isLinkCode, runTurnStep } from "./link/link-turn-steps.js";
import { openOwnKey } from "./link/own-system.js";
import { postponeSendings } from "./link/link-sendings.js";
import { needsKeys, runOperation } from "./operations.js";
import { hideDetails, logProblem } from "./problem-log.js";

// Shorter than the minute after which Claude gives up on a tool call.
const WAIT_MS = 40_000;

const NO_KEY_ANSWER = {
  isAllowed: false,
  code: "no_key",
  message: "The server couldn't make an encryption key for a new conversation.",
  next: "Try again in a few minutes. Nothing was saved.",
};

/**
 * The server's one store, a SQLite Durable Object. It runs one request at a time, so no two can
 * pass a limit together. The rules are in `core`; this only lends them storage, a clock, and an alarm.
 * @extends {DurableObject<import("./env.js").Env>}
 */
export class ServerStore extends DurableObject {
  /** Sessions waiting for something to happen. @type {Set<() => void>} */
  #waiting = new Set();
  #keys;
  #linkKeys;
  #instructionKeys;
  /** The last mark known to be in KV: see `link-restores.js`. @type {string | null} */
  #savedMark = null;
  /** The changes of links being finished, one after another. */
  #finishing = Promise.resolve();
  /** When to try again what a link needs outside the database. */
  #retryLinksAt = Infinity;

  /**
   * @param {import("cloudflare:workers").DurableObjectState} ctx
   * @param {import("./env.js").Env} env
   */
  constructor(ctx, env) {
    super(ctx, env);
    this.#keys = new ConversationKeys(env.OAUTH_KV, env.SERVER_SECRET);
    this.#linkKeys = new ConversationKeys(env.OAUTH_KV, env.SERVER_SECRET, "link-key");
    this.#instructionKeys = new ConversationKeys(
      env.OAUTH_KV,
      env.SERVER_SECRET,
      "instructions-key",
    );
    ctx.storage.transactionSync(() => {
      createTables(ctx.storage.sql);
      ensureHost(this.#open(), {
        signInId: makeGitHubSignInId(env.HOST_GITHUB_ID),
        name: env.HOST_NAME,
      });
    });
  }

  #open() {
    const { storage } = this.ctx;
    return {
      sql: storage.sql,
      now: Date.now(),
      findKey: this.#keys.find,
      transact: (/** @type {() => any} */ run) => storage.transactionSync(run),
    };
  }

  #openLinks = () => ({ ...this.#open(), findKey: this.#linkKeys.find });

  // Without its keys the server still answers, so the off switch and deleting always work.
  async #loadKeys() {
    try {
      await loadKeys(this.#open(), this.#keys);
    } catch (error) {
      logProblem("Loading the keys failed", error);
    }
  }

  async #deleteUnusedKeys() {
    try {
      await deleteUnusedKeys(this.#open(), this.#keys);
    } catch (error) {
      logProblem("Deleting unused keys failed", error);
    }
  }

  #finishLinkChanges() {
    this.#finishing = this.#finishing.then(() => this.#finishNextLinkChanges());
    return this.#finishing;
  }

  async #finishNextLinkChanges() {
    try {
      this.#savedMark = await finishLinkChanges(this.#openLinks(), {
        namespace: this.env.OAUTH_KV,
        keys: this.#linkKeys,
        savedMark: this.#savedMark,
      });
      await deleteOldInstructionKeys(this.#open(), this.#instructionKeys);
      this.#retryLinksAt = Infinity;
    } catch (error) {
      logProblem("Finishing a link's changes failed", error);
      this.#retryLinksAt = Date.now() + LIMITS.keyRetryMs;
    }
  }

  async #startForLinks() {
    try {
      const outside = { namespace: this.env.OAUTH_KV, instructionKeys: this.#instructionKeys };
      const starts = await claimDueLinkStarts(this.#openLinks, outside);
      await Promise.all(
        starts.map(async (start) => {
          const result = await sendWakeup(start, this.env.SERVER_SECRET, fetch);
          this.ctx.storage.transactionSync(() =>
            recordLinkStartResult(this.#open(), start, result),
          );
        }),
      );
    } catch (error) {
      logProblem("Starting a Claude for a link failed", error);
      postponeLinkStarts(this.#open());
    }
  }

  // Whatever goes wrong with a link, everyone's sessions still start.
  async #sendLinkMessages() {
    try {
      const outside = { namespace: this.env.OAUTH_KV, keys: this.#linkKeys, fetcher: fetch };
      await sendDueLinkMessages(this.#openLinks, outside);
    } catch (error) {
      logProblem("Sending a link's messages failed", error);
      postponeSendings(this.#open());
    }
  }

  async #scheduleAlarm() {
    const due = Math.min(findNextDueTime(this.#open()), this.#retryLinksAt);
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > due) await this.ctx.storage.setAlarm(due);
  }

  /**
   * @param {import("./core/log.js").Actor} actor
   * @param {import("./operations.js").OperationName} name
   * @param {any} input
   */
  runOperation(actor, name, input) {
    return hideDetails(`Running ${name} failed`, () => this.#runOperation(actor, name, input));
  }

  /**
   * @param {import("./core/log.js").Actor} actor
   * @param {import("./operations.js").OperationName} name
   * @param {any} input
   */
  async #runOperation(actor, name, input) {
    if (needsKeys(name)) await this.#loadKeys();
    let newConversationId;
    if (name === "proposeBrief" && input.conversationId === undefined) {
      const count = runOperation(this.#open(), actor, "countNewConversation", input);
      if (!count.isAllowed) return count;
      try {
        newConversationId = await prepareConversation(this.#open(), this.#keys);
      } catch (error) {
        logProblem("Making a key failed", error);
        return NO_KEY_ANSWER;
      }
    }
    const context = { ...this.#open(), newConversationId };
    const answer = /** @type {Function} */ (runOperation)(context, actor, name, input);
    for (const wake of this.#waiting) wake();
    await this.#deleteUnusedKeys();
    await this.#finishLinkChanges();
    await this.#scheduleAlarm();
    return answer;
  }

  /**
   * @param {import("./core/log.js").Actor} actor
   * @param {keyof import("./link/link-steps.js").HostSteps} name
   * @param {any} input
   */
  runLinkStep(actor, name, input) {
    return hideDetails(`Running ${name} failed`, async () => {
      const run = () => runHostStep(this.#openLinks, this.#outside(), actor, name, input);
      // In line with the other changes, because two marks saved at once could end in the wrong order.
      const answer = this.#finishing.then(run);
      this.#finishing = answer.then(
        () => {},
        () => {},
      );
      await answer;
      await this.#finishLinkChanges();
      await this.#scheduleAlarm();
      return answer;
    });
  }

  #outside() {
    return {
      namespace: this.env.OAUTH_KV,
      keys: this.#linkKeys,
      instructionKeys: this.#instructionKeys,
      openOwnKey: () => openOwnKey(this.env.SERVER_SECRET),
    };
  }

  /**
   * @param {import("./core/log.js").Actor} actor
   * @param {string} code
   */
  isLinkCode(actor, code) {
    return hideDetails("isLinkCode failed", async () => isLinkCode(this.#openLinks(), actor, code));
  }

  /**
   * @param {import("./core/log.js").Actor} actor
   * @param {keyof import("./link/link-turn-steps.js").TurnSteps} name
   * @param {any} input
   */
  runLinkTurnStep(actor, name, input) {
    return hideDetails(`Running ${name} failed`, async () => {
      const answer = await runTurnStep(this.#openLinks, this.#outside(), actor, name, input);
      await this.#finishLinkChanges();
      await this.#scheduleAlarm();
      return answer;
    });
  }

  /**
   * Answers as soon as the other system has written something new, or after a while with nothing.
   * @param {import("./core/log.js").Actor} actor
   * @param {string} code
   */
  async waitForLinkNews(actor, code) {
    const deadline = Date.now() + WAIT_MS;
    while (Date.now() < deadline) {
      const answer = await this.runLinkTurnStep(actor, "readLinkNews", { code, isLast: false });
      if (!answer.isAllowed || answer.value.messages.length > 0) return answer;
      await this.#waitForChange(deadline - Date.now());
    }
    return this.runLinkTurnStep(actor, "readLinkNews", { code, isLast: true });
  }

  /**
   * @param {keyof import("./link/link-steps.js").OtherOwnerSteps} name
   * @param {any} input
   */
  runOtherOwnerStep(name, input) {
    return hideDetails(`Running ${name} failed`, async () => {
      const answer = await runOtherOwnerStep(this.#openLinks, name, input);
      // Anyone can look, and looking changes nothing, so there is nothing to finish.
      if (answer.isAllowed && (name === "confirmOffer" || name === "rejectOffer")) {
        await this.#finishLinkChanges();
        await this.#scheduleAlarm();
      }
      return answer;
    });
  }

  /** @param {import("./link/a2a-requests.js").A2AMessage} message */
  receiveLinkMessage(message) {
    return hideDetails("Receiving a link's message failed", async () => {
      const outside = { namespace: this.env.OAUTH_KV, keys: this.#linkKeys };
      const answer = await receiveLinkMessage(this.#openLinks, outside, message);
      // A stranger's message changes nothing, so there is nothing to finish.
      if (answer.isAccepted && answer.isNew) {
        for (const wake of this.#waiting) wake();
        await this.#finishLinkChanges();
        await this.#scheduleAlarm();
      }
      return answer;
    });
  }

  /**
   * Answers as soon as a turn has something new to read, or after a while with nothing.
   * @param {import("./core/log.js").Actor} actor
   * @param {string} code
   * @returns {Promise<import("./env.js").WaitAnswer>}
   */
  waitForMessages(actor, code) {
    return hideDetails("Waiting for messages failed", () => this.#waitForMessages(actor, code));
  }

  /**
   * @param {import("./core/log.js").Actor} actor
   * @param {string} code
   * @returns {Promise<import("./env.js").WaitAnswer>}
   */
  async #waitForMessages(actor, code) {
    await this.#loadKeys();
    const deadline = Date.now() + WAIT_MS;
    while (Date.now() < deadline) {
      const answer = runOperation(this.#open(), actor, "readNewMessages", { code });
      if (!answer.isAllowed) return answer;
      const { messages, status, haveOthersReported } = answer.value;
      if (messages.length > 0 || status !== "open" || haveOthersReported) return answer;
      await this.#waitForChange(deadline - Date.now());
    }
    const answer = runOperation(this.#open(), actor, "countEmptyWait", { code });
    await this.#scheduleAlarm();
    if (!answer.isAllowed) return answer;
    return { isAllowed: true, value: { messages: [], canWaitAgain: answer.value.canWaitAgain } };
  }

  /** @param {number} milliseconds */
  async #waitForChange(milliseconds) {
    /** @type {() => void} */
    let wake = () => {};
    const changed = new Promise((resolve) => {
      wake = () => resolve(undefined);
    });
    this.#waiting.add(wake);
    const timer = setTimeout(wake, milliseconds);
    await changed;
    clearTimeout(timer);
    this.#waiting.delete(wake);
  }

  // Ends what is over, deletes what is old, then starts the sessions that are due.
  alarm() {
    return hideDetails("The alarm failed", () => this.#runAlarm());
  }

  async #runAlarm() {
    const { wakeups, notices } = this.ctx.storage.transactionSync(() => {
      const context = this.#open();
      tidyUp(context);
      return { wakeups: claimWakeups(context), notices: claimInvitationNotices(context) };
    });
    await this.#deleteUnusedKeys();
    await this.#finishLinkChanges();
    await Promise.all([
      ...wakeups.map((wakeup) => this.#deliverWakeup(wakeup)),
      ...notices.map((notice) => this.#deliverNotice(notice)),
      this.#sendLinkMessages(),
      this.#startForLinks(),
    ]);
    await this.#scheduleAlarm();
  }

  /** @param {import("./core/wakeups.js").ClaimedWakeup} wakeup */
  async #deliverWakeup(wakeup) {
    const result = await sendWakeup(wakeup, this.env.SERVER_SECRET, fetch);
    this.ctx.storage.transactionSync(() => {
      const context = this.#open();
      if (result === "sent") finishWakeup(context, wakeup.id);
      else if (result === "refused") failWakeup(context, wakeup.id);
      else if (result !== "unclear") postponeWakeup(context, wakeup.id, result.retryAfterMs);
      // An unclear result is tried again when the claim runs out.
    });
  }

  /** @param {import("./core/invitation-notices.js").ClaimedNotice} notice */
  async #deliverNotice(notice) {
    const result = await sendWakeup(notice, this.env.SERVER_SECRET, fetch);
    this.ctx.storage.transactionSync(() => recordNoticeResult(this.#open(), notice, result));
  }

  /** @param {string} signInId */
  findPersonBySignIn(signInId) {
    return hideDetails("findPersonBySignIn failed", async () =>
      findPersonBySignIn(this.#open(), signInId),
    );
  }

  /** @param {string} personId */
  acceptPrivacy(personId) {
    return hideDetails("acceptPrivacy failed", async () =>
      acceptPrivacy(this.#open(), { personId, via: "page" }),
    );
  }

  /**
   * @param {string} personId
   * @param {string} username
   */
  startWebSession(personId, username) {
    return hideDetails("startWebSession failed", async () => {
      saveUsername(this.#open(), personId, username);
      return startWebSession(this.#open(), personId);
    });
  }

  /** @param {string} token */
  findWebSession(token) {
    return hideDetails("findWebSession failed", async () => findWebSession(this.#open(), token));
  }

  /** @param {string} token */
  endWebSession(token) {
    return hideDetails("endWebSession failed", async () => endWebSession(this.#open(), token));
  }

  /** @param {string} token */
  readJoinLink(token) {
    return hideDetails("readJoinLink failed", async () => readJoinLink(this.#open(), token));
  }

  /** @param {{ token: string | null, signInId: string, username: string }} input */
  askToJoin(input) {
    return hideDetails("askToJoin failed", async () => {
      const context = this.#open();
      return context.transact(() => askToJoin(context, input));
    });
  }

  /** @param {string} statusToken */
  readJoinStatus(statusToken) {
    return hideDetails("readJoinStatus failed", async () =>
      readJoinStatus(this.#open(), statusToken),
    );
  }

  readHostName() {
    return hideDetails("readHostName failed", async () => readHostName(this.#open()));
  }

  readLifeDays() {
    return hideDetails("readLifeDays failed", async () => readLifeDays(this.#open()));
  }
}
