import { randomUUID } from "node:crypto";
import { DAY_MS, LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { checkPlainText } from "./plain-text.js";
import { RuleError } from "./rule-error.js";

/**
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {{ id: string, signInId: string, name: string, isHost: boolean, status: "invited" | "active" | "removed", isPaused: boolean }} Person
 */

/**
 * @param {import("./schema.js").Row} row
 * @returns {Person}
 */
function readPersonRow(row) {
  return {
    id: row.id,
    signInId: row.sign_in_id,
    name: row.name,
    isHost: row.is_host === 1,
    status: row.status,
    isPaused: row.is_paused === 1,
  };
}

/**
 * @param {Context} context
 * @param {string} personId
 */
export function findPerson({ sql }, personId) {
  const [row] = sql.exec("SELECT * FROM people WHERE id = ?", personId).toArray();
  return row === undefined ? null : readPersonRow(row);
}

/**
 * The person signing in, or null for a stranger or someone removed.
 * @param {Context} context
 * @param {string} signInId
 */
export function findPersonBySignIn({ sql }, signInId) {
  const [row] = sql
    .exec("SELECT * FROM people WHERE sign_in_id = ? AND status <> 'removed'", signInId)
    .toArray();
  return row === undefined ? null : readPersonRow(row);
}

const refuseStranger = () =>
  new RuleError(
    "not_a_member",
    "You are not a member of the server.",
    "Open the server's website and sign in to finish joining. If you were removed, ask the person who runs it.",
  );

/**
 * Every request passes here first, so removing someone takes effect on their next one.
 * @param {Context} context
 * @param {string} personId
 */
export function requireActivePerson(context, personId) {
  const person = findPerson(context, personId);
  if (person?.status !== "active") {
    throw refuseStranger();
  }
  return person;
}

/**
 * @param {Context} context
 * @param {Actor} actor
 */
export function requireHost(context, actor) {
  if (!requireActivePerson(context, actor.personId).isHost) {
    throw new RuleError(
      "host_only",
      "Only the person who runs the server can do that.",
      "Ask them to do it.",
    );
  }
}

/** @param {Context} context */
export function readHostName({ sql }) {
  const [row] = sql.exec("SELECT name FROM people WHERE is_host = 1").toArray();
  return /** @type {string} */ (row?.name ?? "the person who runs the server");
}

/** @param {string} name */
const checkHostName = (name) =>
  checkPlainText(name, { name: "host's name", maxLength: LIMITS.nameLength, isOneLine: true });

/**
 * A name nobody else here has, so taking over as host never fails over one.
 * @param {Context} context
 * @param {string} signInId
 * @param {string} name
 */
function findFreeName({ sql }, signInId, name) {
  const choices = [name, `${name} (host)`, `${name} (${randomUUID().slice(0, 8)})`];
  const isFree = (/** @type {string} */ choice) =>
    sql.exec("SELECT 1 FROM people WHERE name = ? AND sign_in_id <> ?", choice, signInId).toArray()
      .length === 0;
  return choices.find(isFree) ?? randomUUID();
}

/**
 * Makes the person named in the server's settings its host. Runs at every start.
 * @param {Context} context
 * @param {{ signInId: string, name: string }} host
 */
export function ensureHost(context, { signInId, name }) {
  const { sql, now } = context;
  const [row] = sql.exec("SELECT sign_in_id FROM people WHERE is_host = 1").toArray();
  if (row?.sign_in_id === signInId) {
    // A new name in the settings takes hold unless someone else here already has it.
    sql.exec("UPDATE OR IGNORE people SET name = ? WHERE is_host = 1", checkHostName(name));
    return;
  }
  sql.exec("UPDATE people SET is_host = 0 WHERE is_host = 1");
  sql.exec(
    `INSERT INTO people (id, sign_in_id, name, is_host, status, invited_at)
     VALUES (?, ?, ?, 1, 'invited', ?)
     ON CONFLICT (sign_in_id) DO UPDATE SET is_host = 1,
       status = CASE status WHEN 'removed' THEN 'invited' ELSE status END`,
    randomUUID(),
    signInId,
    findFreeName(context, signInId, checkHostName(name)),
    now,
  );
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ signInId: string, username: string, name: string }} input
 */
export function invitePerson(context, actor, input) {
  requireHost(context, actor);
  const { sql, now } = context;
  const name = checkPlainText(input.name, {
    name: "name",
    maxLength: LIMITS.nameLength,
    isOneLine: true,
  });
  const [taken] = sql
    .exec("SELECT 1 FROM people WHERE name = ? AND sign_in_id <> ?", name, input.signInId)
    .toArray();
  if (taken !== undefined) {
    throw new RuleError(
      "name_taken",
      `Someone here is already called ${name}.`,
      "Invite them again under another name.",
    );
  }
  const [known] = sql
    .exec("SELECT status FROM people WHERE sign_in_id = ?", input.signInId)
    .toArray();
  if (known !== undefined && known.status !== "removed") {
    throw new RuleError(
      "already_invited",
      "That account is already invited.",
      "Send them the message on the People page, if you haven't yet.",
    );
  }
  sql.exec(
    `INSERT INTO people (id, sign_in_id, name, status, invited_at) VALUES (?, ?, ?, 'invited', ?)
     ON CONFLICT (sign_in_id) DO UPDATE SET name = excluded.name, status = 'invited',
       invited_at = excluded.invited_at, privacy_accepted_at = NULL, is_paused = 0`,
    randomUUID(),
    input.signInId,
    name,
    now,
  );
  const invited = findPersonBySignIn(context, input.signInId);
  if (invited !== null) saveUsername(context, invited.id, input.username);
  sql.exec("UPDATE join_requests SET status = 'approved' WHERE sign_in_id = ?", input.signInId);
  recordInLog(context, actor, "invite_person");
}

/**
 * @param {Context} context
 * @param {string} personId
 * @param {string} username
 */
export function saveUsername({ sql }, personId, username) {
  sql.exec(
    `INSERT INTO usernames (person_id, username) VALUES (?, ?)
     ON CONFLICT (person_id) DO UPDATE SET username = excluded.username`,
    personId,
    username,
  );
}

/**
 * Joins an invited person, once they have read who can see their messages.
 * @param {Context} context
 * @param {Actor} actor
 */
export function acceptPrivacy(context, actor) {
  const person = findPerson(context, actor.personId);
  if (person === null || person.status === "removed") {
    throw refuseStranger();
  }
  context.sql.exec(
    "UPDATE people SET status = 'active', privacy_accepted_at = ? WHERE id = ?",
    context.now,
    person.id,
  );
  context.sql.exec("DELETE FROM join_requests WHERE sign_in_id = ?", person.signInId);
  recordInLog(context, actor, "accept_privacy");
}

/**
 * Cuts someone off: no sign-in, no Claude, no wake-ups, and their conversations end.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ personId: string }} input
 */
export function removePerson(context, actor, { personId }) {
  requireHost(context, actor);
  const { sql, now } = context;
  const person = findPerson(context, personId);
  if (person === null || person.status === "removed") {
    throw new RuleError(
      "not_found",
      "There is no such person here.",
      "Look at the People page. They may already be removed.",
    );
  }
  if (person.isHost) {
    throw new RuleError(
      "host_stays",
      "The host can't be removed.",
      "To stop the server, use the off switch for everyone.",
    );
  }
  sql.exec("UPDATE people SET status = 'removed' WHERE id = ?", personId);
  sql.exec("DELETE FROM join_requests WHERE sign_in_id = ?", person.signInId);
  for (const table of [
    "web_sessions",
    "connections",
    "wake_settings",
    "task_status",
    "guard_checks",
    "guard_failures",
    "task_holds",
  ]) {
    sql.exec(`DELETE FROM ${table} WHERE person_id = ?`, personId);
  }
  const theirs = `(SELECT conversation_id FROM participants WHERE person_id = ?)`;
  // Kept as ended, a draft would show a topic to someone it was never sent to.
  sql.exec(`DELETE FROM conversations WHERE status = 'draft' AND id IN ${theirs}`, personId);
  sql.exec(`DELETE FROM turns WHERE conversation_id IN ${theirs}`, personId);
  sql.exec(`DELETE FROM waits WHERE conversation_id IN ${theirs}`, personId);
  sql.exec(
    `DELETE FROM questions WHERE answered_at IS NULL AND conversation_id IN ${theirs}`,
    personId,
  );
  sql.exec(
    `DELETE FROM wakeups WHERE status = 'waiting' AND conversation_id IN ${theirs}`,
    personId,
  );
  sql.exec(
    `UPDATE briefs SET status = 'ended'
     WHERE status IN ('approved', 'proposed') AND conversation_id IN ${theirs}`,
    personId,
  );
  sql.exec(
    `UPDATE conversations SET status = 'ended', ended_at = ?
     WHERE status <> 'ended' AND id IN ${theirs}`,
    now,
    personId,
  );
  recordInLog(context, actor, "remove_person");
}

/**
 * The people someone sees here: whoever runs the server, and those they have had a conversation
 * with. The host sees everyone. A draft its writer hasn't approved shows nobody to the other side.
 * @param {Context} context
 * @param {Actor} actor
 */
export function listPeople({ sql }, actor) {
  return sql
    .exec(
      `SELECT id, name FROM people WHERE status = 'active' AND id <> ?1 AND (
         is_host = 1
         OR EXISTS (SELECT 1 FROM people WHERE id = ?1 AND is_host = 1)
         OR EXISTS (
           SELECT 1 FROM participants AS mine
             JOIN participants AS theirs USING (conversation_id)
             JOIN conversations ON conversations.id = conversation_id
           WHERE mine.person_id = ?1 AND theirs.person_id = people.id
             AND (conversations.status <> 'draft' OR created_by = ?1)))
       ORDER BY name`,
      actor.personId,
    )
    .toArray()
    .map((row) => ({ id: /** @type {string} */ (row.id), name: /** @type {string} */ (row.name) }));
}

/**
 * Counts a look-up of someone's GitHub account before it is made, so nobody can work through a list
 * of names to learn who is here, or have the server ask GitHub without end.
 * @param {Context} context
 * @param {Actor} actor
 */
export function countFriendLookup(context, actor) {
  const { sql, now } = context;
  const [{ count }] = sql
    .exec(
      "SELECT COUNT(*) AS count FROM log WHERE person_id = ? AND action = 'look_up_friend' AND at > ?",
      actor.personId,
      now - DAY_MS,
    )
    .toArray();
  if (count >= LIMITS.friendLookupsPerPersonPerDay) {
    throw new RuleError(
      "too_many_lookups",
      `You have looked up ${count} GitHub usernames in the last day, which is the limit.`,
      "Try again tomorrow. People you have already talked with are in check_conversations, and need no username.",
    );
  }
  recordInLog(context, actor, "look_up_friend");
}

/**
 * Finds who to start a conversation with: someone already seen here, or whoever signs in with the
 * GitHub account the person named. Every miss gets the same answer, whatever the reason.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ friendId?: string, friendAccount?: { signInId: string, username: string } }} friend
 */
export function requireFriend(context, actor, { friendId, friendAccount }) {
  if (friendAccount === undefined) {
    if (listPeople(context, actor).some(({ id }) => id === friendId)) {
      return /** @type {string} */ (friendId);
    }
  } else {
    const friend = findPersonBySignIn(context, friendAccount.signInId);
    if (friend?.status === "active" && friend.id !== actor.personId) {
      saveUsername(context, friend.id, friendAccount.username);
      return friend.id;
    }
  }
  throw refuseUnknownFriend(readHostName(context));
}

/** @param {string} hostName */
export const refuseUnknownFriend = (hostName) =>
  new RuleError(
    "unknown_friend",
    "There's nobody to talk with under that id or GitHub username.",
    `Ask your account owner for the other person's exact GitHub username, and send it as friend_username. If that's what you did, that person may not have joined yet: your account owner can ask them, or ${hostName}, who invites people.`,
  );

/**
 * Everyone, for the host's page.
 * @param {Context} context
 * @param {Actor} actor
 */
export function listEveryone(context, actor) {
  requireHost(context, actor);
  return context.sql
    .exec("SELECT * FROM people LEFT JOIN usernames ON person_id = id ORDER BY name")
    .toArray()
    .map((row) => ({
      ...readPersonRow(row),
      username: /** @type {string | null} */ (row.username),
    }));
}

/** @param {Context} context */
export function isServerPaused({ sql }) {
  return sql.exec("SELECT 1 FROM settings WHERE name = 'server_paused'").toArray().length > 0;
}
