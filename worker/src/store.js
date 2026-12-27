import { DurableObject } from "cloudflare:workers";
import { claimAlerts, finishAlert } from "./core/alerts.js";
import { findNextDueTime, tidyUp } from "./core/housekeeping.js";
import {
  acceptPrivacy,
  ensureHost,
  findPersonBySignIn,
  readHostName,
  saveUsername,
} from "./core/people.js";
import { createTables } from "./core/schema.js";
import { claimWakeups, failWakeup, finishWakeup, postponeWakeup } from "./core/wakeups.js";
import { endWebSession, findWebSession, startWebSession } from "./core/web-sessions.js";
import { sendAlert, sendWakeup } from "./delivery.js";
import { makeGitHubSignInId } from "./github-sign-in.js";
import { runOperation } from "./operations.js";

// Shorter than the minute after which Claude gives up on a tool call.
const WAIT_MS = 40_000;

/**
 * The server's one store, a SQLite Durable Object. It runs one request at a time, so no two can
 * pass a limit together. The rules are in `core`; this only lends them storage, a clock and an alarm.
 * @extends {DurableObject<import("./env.js").Env>}
 */
export class ServerStore extends DurableObject {
  /** Sessions waiting for something to happen. @type {Set<() => void>} */
  #waiting = new Set();

  /**
   * @param {import("cloudflare:workers").DurableObjectState} ctx
   * @param {import("./env.js").Env} env
   */
  constructor(ctx, env) {
    super(ctx, env);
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
      transact: (/** @type {() => any} */ run) => storage.transactionSync(run),
    };
  }

  async #scheduleAlarm() {
    const due = findNextDueTime(this.#open());
    const current = await this.ctx.storage.getAlarm();
    if (current === null || current > due) await this.ctx.storage.setAlarm(due);
  }

  /**
   * @param {import("./core/log.js").Actor} actor
   * @param {import("./operations.js").OperationName} name
   * @param {any} input
   */
  async runOperation(actor, name, input) {
    const answer = /** @type {Function} */ (runOperation)(this.#open(), actor, name, input);
    for (const wake of this.#waiting) wake();
    await this.#scheduleAlarm();
    return answer;
  }

  /**
   * Answers as soon as a turn has something new to read, or after a while with nothing.
   * @param {import("./core/log.js").Actor} actor
   * @param {string} code
   * @returns {Promise<import("./env.js").WaitAnswer>}
   */
  async waitForMessages(actor, code) {
    const deadline = Date.now() + WAIT_MS;
    while (Date.now() < deadline) {
      const answer = runOperation(this.#open(), actor, "readNewMessages", { code });
      if (!answer.isAllowed || answer.value.messages.length > 0 || answer.value.status !== "open") {
        return answer;
      }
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

  // Ends what is over, deletes what is old, then starts sessions and sends alerts that are due.
  async alarm() {
    const { claimedWakeups, claimedAlerts } = this.ctx.storage.transactionSync(() => {
      const context = this.#open();
      tidyUp(context);
      return { claimedWakeups: claimWakeups(context), claimedAlerts: claimAlerts(context) };
    });
    await Promise.all([
      ...claimedWakeups.map((wakeup) => this.#deliverWakeup(wakeup)),
      ...claimedAlerts.map((alert) => this.#deliverAlert(alert)),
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

  /** @param {ReturnType<typeof claimAlerts>[number]} alert */
  async #deliverAlert(alert) {
    if (await sendAlert(alert, fetch)) finishAlert(this.#open(), alert);
  }

  /** @param {string} signInId */
  findPersonBySignIn(signInId) {
    return findPersonBySignIn(this.#open(), signInId);
  }

  /** @param {string} personId */
  acceptPrivacy(personId) {
    acceptPrivacy(this.#open(), { personId, via: "page" });
  }

  /**
   * @param {string} personId
   * @param {string} username
   */
  startWebSession(personId, username) {
    saveUsername(this.#open(), personId, username);
    return startWebSession(this.#open(), personId);
  }

  /** @param {string} token */
  findWebSession(token) {
    return findWebSession(this.#open(), token);
  }

  /** @param {string} token */
  endWebSession(token) {
    endWebSession(this.#open(), token);
  }

  readHostName() {
    return readHostName(this.#open());
  }
}
