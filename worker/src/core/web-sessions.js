import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { findPerson } from "./people.js";
import { createSecret, hashSecret } from "./secrets.js";

/**
 * @typedef {import("./log.js").Context} Context
 */

/**
 * @param {Context} context
 * @param {string} personId
 */
export function startWebSession(context, personId) {
  const token = createSecret();
  context.sql.exec(
    "INSERT INTO web_sessions (token_hash, person_id, expires_at) VALUES (?, ?, ?)",
    hashSecret(token),
    personId,
    context.now + LIMITS.webSessionMs,
  );
  recordInLog(context, { personId, via: "page" }, "sign_in");
  return token;
}

/**
 * Who a browser is signed in as. It may be someone invited who hasn't joined yet.
 * @param {Context} context
 * @param {string} token
 */
export function findWebSession(context, token) {
  const [session] = context.sql
    .exec(
      "SELECT person_id FROM web_sessions WHERE token_hash = ? AND expires_at > ?",
      hashSecret(token),
      context.now,
    )
    .toArray();
  const person = session === undefined ? null : findPerson(context, session.person_id);
  return person?.status === "removed" ? null : person;
}

/**
 * @param {Context} context
 * @param {import("./log.js").Actor} actor
 */
export function endEverySession(context, actor) {
  context.sql.exec("DELETE FROM web_sessions WHERE person_id = ?", actor.personId);
  recordInLog(context, actor, "end_every_session");
}

/**
 * @param {Context} context
 * @param {string} token
 */
export function endWebSession({ sql }, token) {
  sql.exec("DELETE FROM web_sessions WHERE token_hash = ?", hashSecret(token));
}
