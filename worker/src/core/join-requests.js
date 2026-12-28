import { randomUUID } from "node:crypto";
import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { invitePerson, isServerPaused, requireHost } from "./people.js";
import { RuleError } from "./rule-error.js";
import { createSecret, hashSecret } from "./secrets.js";

/**
 * How someone shares their GitHub username: the host sends a link, they sign in with GitHub
 * behind it, and that becomes a request. Neither the link nor the request lets anyone in. Only the
 * host's yes does.
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {{ id: string, username: string, requestedAt: number, wasRemoved: boolean }} JoinRequest
 * @typedef {"live" | "gone" | "server_paused"} JoinLinkState
 * @typedef {{ isWaiting: true, statusToken: string } | { isWaiting: false, state: "no_link" | Exclude<JoinLinkState, "live"> }} JoinAnswer
 */

/**
 * @param {Context} context
 * @param {Actor} actor
 */
export function makeJoinLink(context, actor) {
  requireHost(context, actor);
  if (listJoinLinks(context, actor).length >= LIMITS.maxJoinLinks) {
    throw new RuleError(
      "too_many_links",
      `You have ${LIMITS.maxJoinLinks} links that nobody has used yet, which is the limit.`,
      "Cancel one on the People page, then make a new one.",
    );
  }
  const token = createSecret();
  const expiresAt = context.now + LIMITS.joinLinkMs;
  context.sql.exec(
    "INSERT INTO join_links (id, token_hash, expires_at) VALUES (?, ?, ?)",
    randomUUID(),
    hashSecret(token),
    expiresAt,
  );
  recordInLog(context, actor, "make_join_link");
  return { token, expiresAt };
}

/**
 * The links nobody has used yet. What they open with isn't kept, so they can't be shown again.
 * @param {Context} context
 * @param {Actor} actor
 */
export function listJoinLinks(context, actor) {
  requireHost(context, actor);
  return context.sql
    .exec(
      "SELECT id, expires_at FROM join_links WHERE expires_at > ? ORDER BY expires_at, id",
      context.now,
    )
    .toArray()
    .map((row) => ({
      id: /** @type {string} */ (row.id),
      expiresAt: /** @type {number} */ (row.expires_at),
    }));
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ linkId: string }} input
 */
export function cancelJoinLink(context, actor, { linkId }) {
  requireHost(context, actor);
  context.sql.exec("DELETE FROM join_links WHERE id = ?", linkId);
  recordInLog(context, actor, "cancel_join_link");
}

/**
 * Whether a link can be used now. One that is wrong, used, cancelled, or too old is just gone.
 * @param {Context} context
 * @param {string} token
 * @returns {JoinLinkState}
 */
export function readJoinLink(context, token) {
  const isKnown =
    context.sql
      .exec(
        "SELECT 1 FROM join_links WHERE token_hash = ? AND expires_at > ?",
        hashSecret(token),
        context.now,
      )
      .toArray().length > 0;
  if (!isKnown) return "gone";
  return isServerPaused(context) ? "server_paused" : "live";
}

/**
 * Turns a link into a request, for someone GitHub has just named. Someone who asked before keeps
 * their request, needs no link to see it again, and leaves theirs good for someone else. It runs as
 * one transaction, so a link opened twice at once makes one request.
 * @param {Context} context
 * @param {{ token: string | null, signInId: string, username: string }} input
 * @returns {JoinAnswer}
 */
export function askToJoin(context, { token, signInId, username }) {
  const { sql, now } = context;
  const statusToken = createSecret();
  const waiting = sql
    .exec(
      `UPDATE join_requests SET username = ?, status_token_hash = ?
       WHERE sign_in_id = ? AND status = 'waiting' AND requested_at > ? RETURNING id`,
      username,
      hashSecret(statusToken),
      signInId,
      now - LIMITS.joinRequestMs,
    )
    .toArray();
  if (waiting.length > 0) return { isWaiting: true, statusToken };
  if (token === null) return { isWaiting: false, state: "no_link" };
  const state = readJoinLink(context, token);
  if (state !== "live") return { isWaiting: false, state };
  sql.exec("DELETE FROM join_links WHERE token_hash = ?", hashSecret(token));
  sql.exec(
    `INSERT OR REPLACE INTO join_requests
       (id, sign_in_id, username, status_token_hash, status, requested_at)
     VALUES (?, ?, ?, ?, 'waiting', ?)`,
    randomUUID(),
    signInId,
    username,
    hashSecret(statusToken),
    now,
  );
  recordInLog(context, { personId: null, via: "page" }, "ask_to_join");
  return { isWaiting: true, statusToken };
}

/**
 * What the browser that asked may know about its own request, and nothing else.
 * @param {Context} context
 * @param {string} statusToken
 * @returns {{ status: "waiting" | "approved", username: string } | null}
 */
export function readJoinStatus({ sql, now }, statusToken) {
  const [row] = sql
    .exec(
      "SELECT status, username FROM join_requests WHERE status_token_hash = ? AND requested_at > ?",
      hashSecret(statusToken),
      now - LIMITS.joinRequestMs,
    )
    .toArray();
  return row === undefined ? null : { status: row.status, username: row.username };
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @returns {JoinRequest[]}
 */
export function listJoinRequests(context, actor) {
  requireHost(context, actor);
  return context.sql
    .exec(
      `SELECT join_requests.*, people.id IS NOT NULL AS was_removed
       FROM join_requests LEFT JOIN people
         ON people.sign_in_id = join_requests.sign_in_id AND people.status = 'removed'
       WHERE join_requests.status = 'waiting' AND requested_at > ?
       ORDER BY requested_at, join_requests.id`,
      context.now - LIMITS.joinRequestMs,
    )
    .toArray()
    .map((row) => ({
      id: row.id,
      username: row.username,
      requestedAt: row.requested_at,
      wasRemoved: row.was_removed === 1,
    }));
}

/**
 * Invites the account that asked. It is the account GitHub named then, whatever a form says now.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ requestId: string, name: string }} input
 */
export function approveJoinRequest(context, actor, { requestId, name }) {
  requireHost(context, actor);
  const [request] = context.sql
    .exec(
      "SELECT * FROM join_requests WHERE id = ? AND status = 'waiting' AND requested_at > ?",
      requestId,
      context.now - LIMITS.joinRequestMs,
    )
    .toArray();
  if (request === undefined) {
    throw new RuleError(
      "request_gone",
      "That request is no longer waiting.",
      "Look at the People page. If the person you invited isn't there, make them a new link.",
    );
  }
  invitePerson(context, actor, { signInId: request.sign_in_id, username: request.username, name });
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ requestId: string }} input
 */
export function declineJoinRequest(context, actor, { requestId }) {
  requireHost(context, actor);
  context.sql.exec("DELETE FROM join_requests WHERE id = ? AND status = 'waiting'", requestId);
  recordInLog(context, actor, "decline_join_request");
}
