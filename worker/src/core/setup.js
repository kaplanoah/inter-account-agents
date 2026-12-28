import { deletePasses } from "./chat-passes.js";
import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { readTaskStatus } from "./task-status.js";
import { forgetWakeSettings, hasWakeSettings } from "./wakeups.js";

/**
 * What someone who has joined still has to do, worked out from what the server has seen. It is
 * never stored, so it is right whenever they come back, from any device or session.
 * @typedef {"connect_chat" | "connect_background" | "save_task" | "test_task" | "wait_for_test" | "retry_test" | "fix_token" | "fix_task" | "fix_guard" | "done"} SetupStep
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {"chat" | "background"} DoorName
 */

/** @type {Record<import("./task-status.js").TaskStatus, SetupStep>} */
const STEP_AFTER_TASK = {
  testing: "wait_for_test",
  works: "done",
  refused: "fix_token",
  unreached: "retry_test",
  unanswered: "fix_task",
  unguarded: "fix_guard",
};

/**
 * @param {Context} context
 * @param {string} personId
 * @returns {SetupStep}
 */
export function findSetupStep(context, personId) {
  const connected = context.sql
    .exec("SELECT door FROM connections WHERE person_id = ?", personId)
    .toArray()
    .map(({ door }) => door);
  if (!connected.includes("chat")) return "connect_chat";
  if (!connected.includes("background")) return "connect_background";
  if (!hasWakeSettings(context, personId)) return "save_task";
  const task = readTaskStatus(context, personId);
  if (task === null) return "test_task";
  if (task.status === "testing" && task.changedAt + LIMITS.taskTestMs <= context.now) {
    return "fix_task";
  }
  return STEP_AFTER_TASK[task.status];
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ door: DoorName }} input
 */
export function saveConnection(context, actor, { door }) {
  context.sql.exec(
    "INSERT OR IGNORE INTO connections (person_id, door) VALUES (?, ?)",
    actor.personId,
    door,
  );
  recordInLog(context, actor, `connect_${door}`);
}

/**
 * @param {Context} context
 * @param {Actor} actor
 */
export function forgetConnections(context, actor) {
  context.sql.exec("DELETE FROM connections WHERE person_id = ?", actor.personId);
  deletePasses(context, { personId: actor.personId });
  recordInLog(context, actor, "disconnect");
}

/**
 * Takes someone back to where they first signed in: they accept who can read their messages, and
 * connect everything, again. Their conversations stay, and wait until they are done.
 * @param {Context} context
 * @param {Actor} actor
 */
export function startSetupAgain(context, actor) {
  forgetConnections(context, actor);
  forgetWakeSettings(context, actor);
  context.sql.exec(
    "UPDATE people SET status = 'invited', privacy_accepted_at = NULL WHERE id = ?",
    actor.personId,
  );
  recordInLog(context, actor, "start_setup_again");
}
