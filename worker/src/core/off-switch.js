import { recordInLog } from "./log.js";
import { requireHost } from "./people.js";
import { endSleep } from "./questions.js";
import { queueWakeup } from "./wakeups.js";

/**
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 */

/**
 * Ends turns the off switch cut short. Each is queued to start over, which waits for the switch.
 * @param {Context} context
 * @param {string} [personId] Everyone's, unless given.
 */
function cutTurnsShort(context, personId) {
  endSleep(context, personId);
  const turns = context.sql
    .exec(
      "DELETE FROM turns WHERE ?1 IS NULL OR person_id = ?1 RETURNING person_id, conversation_id",
      personId ?? null,
    )
    .toArray();
  for (const turn of turns) {
    // A new row, so that Claude's late answer to the start that was cut short can't mark it as sent.
    context.sql.exec(
      "DELETE FROM wakeups WHERE status = 'waiting' AND person_id = ? AND conversation_id = ?",
      turn.person_id,
      turn.conversation_id,
    );
    queueWakeup(context, turn.person_id, turn.conversation_id, { isForMessagesOnly: false });
  }
}

/**
 * One person's own off switch: their Claude sends nothing and is not woken.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ isPaused: boolean }} input
 */
export function setPaused(context, actor, { isPaused }) {
  context.sql.exec(
    "UPDATE people SET is_paused = ? WHERE id = ?",
    isPaused ? 1 : 0,
    actor.personId,
  );
  if (isPaused) cutTurnsShort(context, actor.personId);
  recordInLog(context, actor, isPaused ? "pause" : "unpause");
}

/**
 * The host's off switch: it stops all sending and wake-ups, for everyone.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ isPaused: boolean }} input
 */
export function setServerPaused(context, actor, { isPaused }) {
  requireHost(context, actor);
  if (isPaused) {
    context.sql.exec("INSERT OR REPLACE INTO settings (name, value) VALUES ('server_paused', '1')");
    cutTurnsShort(context);
  } else {
    context.sql.exec("DELETE FROM settings WHERE name = 'server_paused'");
  }
  recordInLog(context, actor, isPaused ? "pause_server" : "unpause_server");
}
