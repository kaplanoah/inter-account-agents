import { passesCheck } from "./guard.js";
import { countWakeup, findNextAllowedWakeup, forgetHold } from "./holds.js";
import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { findPerson, isServerPaused } from "./people.js";
import { RuleError } from "./rule-error.js";
import { createSecret, hashSecret } from "./secrets.js";
import { readTaskStatus, saveGuardFailure, saveTaskStatus } from "./task-status.js";
import { queueMissedTurns, readWakeSettings, resumeTask } from "./wakeups.js";

/**
 * A test starts someone's background task with a code that opens no conversation. The task hands the
 * code back, which proves the whole path works before anyone is waiting on it.
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 */

/**
 * @param {Context} context
 * @param {Actor} actor
 */
export function startTaskTest(context, actor) {
  const { personId } = actor;
  const settings = readWakeSettings(context, personId);
  if (settings === null) {
    throw new RuleError(
      "no_task",
      "There is no background task to test yet.",
      "Save its Fire URL and token on the setup page first.",
    );
  }
  if (findPerson(context, personId)?.isPaused) {
    throw new RuleError(
      "paused",
      "Your task is saved, but your off switch is on, so it can't be tested.",
      "Turn your Claude back on, then test the task on the setup page.",
    );
  }
  if (isServerPaused(context)) {
    throw new RuleError(
      "server_paused",
      "Your task is saved, but the host has switched everything off for now.",
      "Test the task on the setup page once they switch it back on.",
    );
  }
  if (findNextAllowedWakeup(context, personId) > context.now) {
    throw new RuleError(
      "daily_limit",
      `Your background Claude has already started ${LIMITS.wakeupsPerPersonPerDay} times today.`,
      "Test the task on the setup page tomorrow.",
    );
  }
  const code = createSecret();
  countWakeup(context, personId);
  saveTaskStatus(context, personId, "testing", hashSecret(code));
  recordInLog(context, actor, "start_task_test");
  return { personId, ...settings, turnCode: code };
}

/**
 * Records a test that Claude never started. One it did start is finished by the task's answer. The
 * code says which test it was, so an older one can't end the one that took its place.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string, status: "refused" | "unreached" }} input
 */
export function failTaskTest(context, { personId }, { code, status }) {
  const current = readTaskStatus(context, personId);
  if (current?.status !== "testing" || current.testCodeHash !== hashSecret(code)) return;
  saveTaskStatus(context, personId, status);
}

/**
 * Whether a code belongs to the owner's own latest test, and still counts.
 * @param {Context} context
 * @param {string} personId
 * @param {string} code
 */
export function isTestCode(context, personId, code) {
  const current = readTaskStatus(context, personId);
  return (
    current?.testCodeHash === hashSecret(code) &&
    current.changedAt + LIMITS.turnStartMs > context.now
  );
}

/**
 * What a code shows if it is the owner's own test: that their task works, as long as its other tools
 * are locked.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ code: string, guardAnswer: string }} input
 * @returns {"not_a_test" | "works" | "unguarded"}
 */
export function answerTaskTest(context, actor, { code, guardAnswer }) {
  if (!isTestCode(context, actor.personId, code)) return "not_a_test";
  if (!passesCheck(context, actor.personId, { code, guardAnswer })) {
    saveGuardFailure(context, actor.personId);
    recordInLog(context, actor, "miss_guard");
    return "unguarded";
  }
  resumeTask(context, actor.personId);
  forgetHold(context, actor.personId);
  queueMissedTurns(context, actor.personId);
  recordInLog(context, actor, "answer_task_test");
  return "works";
}
