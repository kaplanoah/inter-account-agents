import { LIMITS } from "./limits.js";

/**
 * Why someone is alerted. An alert never carries a name, a topic or any words from a message.
 * @typedef {"invitation" | "message" | "needs_you" | "finished" | "limit" | "wake_failed" | "no_answer" | "resting" | "action"} AlertKind
 * @typedef {import("./log.js").Context} Context
 */

/**
 * Queues an alert, at most one of each kind at a time, for someone who asked for alerts.
 * @param {Context} context
 * @param {string} personId
 * @param {AlertKind} kind
 */
export function addAlert({ sql, now }, personId, kind) {
  sql.exec(
    `INSERT INTO alerts (person_id, kind, due_at)
     SELECT person_id, ?, ? FROM alert_settings WHERE person_id = ?
     ON CONFLICT (person_id, kind) DO NOTHING`,
    kind,
    now,
    personId,
  );
}

/**
 * Takes the alerts that are due, leaving each to be tried again unless it is reported sent.
 * @param {Context} context
 */
export function claimAlerts({ sql, now }) {
  sql.exec("DELETE FROM alerts WHERE attempts >= ?", LIMITS.maxAlertAttempts);
  const due = sql
    .exec(
      `SELECT person_id, kind, channel, attempts FROM alerts JOIN alert_settings USING (person_id)
       WHERE due_at <= ?`,
      now,
    )
    .toArray();
  for (const { person_id: personId, kind, attempts } of due) {
    sql.exec(
      "UPDATE alerts SET attempts = attempts + 1, due_at = ? WHERE person_id = ? AND kind = ?",
      now + LIMITS.deliveryLeaseMs * 2 ** attempts,
      personId,
      kind,
    );
  }
  return due.map((row) => ({
    personId: /** @type {string} */ (row.person_id),
    kind: /** @type {AlertKind} */ (row.kind),
    channel: /** @type {string} */ (row.channel),
  }));
}

/**
 * @param {Context} context
 * @param {{ personId: string, kind: AlertKind }} alert
 */
export function finishAlert({ sql }, { personId, kind }) {
  sql.exec("DELETE FROM alerts WHERE person_id = ? AND kind = ?", personId, kind);
}
