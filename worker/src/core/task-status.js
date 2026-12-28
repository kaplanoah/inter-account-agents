/**
 * Whether someone's background task is known to work. `testing`: a test is on its way. `refused`:
 * Claude wouldn't start it. `unreached`: Claude was busy or down. `unanswered`: it started and
 * never reported back. `unguarded`: it answered, but its other tools aren't locked. That stays until
 * a session shows that they are.
 * @typedef {"testing" | "works" | "refused" | "unreached" | "unanswered" | "unguarded"} TaskStatus
 * @typedef {import("./log.js").Context} Context
 */

/**
 * @param {Context} context
 * @param {string} personId
 */
export function readTaskStatus({ sql }, personId) {
  const [row] = sql
    .exec(
      `SELECT task_status.*, guard_failures.person_id IS NOT NULL AS is_unguarded
       FROM task_status LEFT JOIN guard_failures USING (person_id) WHERE person_id = ?`,
      personId,
    )
    .toArray();
  if (row === undefined) return null;
  return {
    status: /** @type {TaskStatus} */ (
      row.is_unguarded === 1 && row.status === "unanswered" ? "unguarded" : row.status
    ),
    testCodeHash: /** @type {string | null} */ (row.test_code_hash),
    changedAt: /** @type {number} */ (row.changed_at),
  };
}

/**
 * @param {Context} context
 * @param {string} personId
 * @param {Exclude<TaskStatus, "unguarded">} status
 * @param {string | null} [testCodeHash]
 */
export function saveTaskStatus({ sql, now }, personId, status, testCodeHash = null) {
  if (status === "works") sql.exec("DELETE FROM guard_failures WHERE person_id = ?", personId);
  sql.exec(
    `INSERT OR REPLACE INTO task_status (person_id, status, test_code_hash, changed_at)
     VALUES (?, ?, ?, ?)`,
    personId,
    status,
    testCodeHash,
    now,
  );
}

/**
 * Records that someone's background Claude ran without its guard. The table of statuses can't hold
 * a new one without breaking the version before, so this one has a table of its own.
 * @param {Context} context
 * @param {string} personId
 */
export function saveGuardFailure(context, personId) {
  saveTaskStatus(context, personId, "unanswered");
  context.sql.exec("INSERT OR IGNORE INTO guard_failures (person_id) VALUES (?)", personId);
}

/**
 * @param {Context} context
 * @param {string} personId
 */
export function forgetTaskStatus({ sql }, personId) {
  sql.exec("DELETE FROM guard_failures WHERE person_id = ?", personId);
  sql.exec("DELETE FROM task_status WHERE person_id = ?", personId);
}
