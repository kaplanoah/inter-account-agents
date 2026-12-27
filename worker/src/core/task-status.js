/**
 * Whether someone's background task is known to work. `testing`: a test is on its way. `refused`:
 * Claude wouldn't start it. `unreached`: Claude was busy or down. `unanswered`: it started and
 * never reported back.
 * @typedef {"testing" | "works" | "refused" | "unreached" | "unanswered"} TaskStatus
 * @typedef {import("./log.js").Context} Context
 */

/**
 * @param {Context} context
 * @param {string} personId
 */
export function readTaskStatus({ sql }, personId) {
  const [row] = sql.exec("SELECT * FROM task_status WHERE person_id = ?", personId).toArray();
  if (row === undefined) return null;
  return {
    status: /** @type {TaskStatus} */ (row.status),
    testCodeHash: /** @type {string | null} */ (row.test_code_hash),
    changedAt: /** @type {number} */ (row.changed_at),
  };
}

/**
 * @param {Context} context
 * @param {string} personId
 * @param {TaskStatus} status
 * @param {string | null} [testCodeHash]
 */
export function saveTaskStatus({ sql, now }, personId, status, testCodeHash = null) {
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
 * @param {Context} context
 * @param {string} personId
 */
export function forgetTaskStatus({ sql }, personId) {
  sql.exec("DELETE FROM task_status WHERE person_id = ?", personId);
}
