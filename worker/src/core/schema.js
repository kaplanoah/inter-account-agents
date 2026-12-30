import { createLinkTables } from "../link/link-schema.js";

/**
 * The storage the core needs: what a SQLite Durable Object gives, and what node:sqlite plays in
 * the tests.
 * @typedef {string | number | null} SqlValue
 * @typedef {Record<string, any>} Row
 * @typedef {{ exec: (query: string, ...bindings: SqlValue[]) => { toArray: () => Row[] } }} Sql
 */

const TABLES = [
  `CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY,
    sign_in_id TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    is_host INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL CHECK (status IN ('invited', 'active', 'removed')),
    is_paused INTEGER NOT NULL DEFAULT 0,
    invited_at INTEGER NOT NULL,
    privacy_accepted_at INTEGER
  )`,
  // Only for showing who is who. A username can change hands, so nothing is decided by it.
  `CREATE TABLE IF NOT EXISTS usernames (
    person_id TEXT PRIMARY KEY REFERENCES people (id) ON DELETE CASCADE,
    username TEXT NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS conversations (
    id TEXT PRIMARY KEY,
    topic TEXT NOT NULL,
    created_by TEXT NOT NULL REFERENCES people (id),
    created_at INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('draft', 'invited', 'open', 'closing', 'ended')),
    closing_at INTEGER,
    ended_at INTEGER
  )`,
  // How many days each message is kept, and the conversation after it ends, as set when it started.
  `CREATE TABLE IF NOT EXISTS conversation_lives (
    conversation_id TEXT PRIMARY KEY REFERENCES conversations (id) ON DELETE CASCADE,
    days INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS participants (
    conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people (id),
    status TEXT NOT NULL CHECK (status IN ('invited', 'active', 'needs_owner', 'done')),
    note TEXT NOT NULL DEFAULT '',
    next_step TEXT NOT NULL DEFAULT '',
    person_read_to INTEGER NOT NULL DEFAULT 0,
    background_read_to INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (conversation_id, person_id)
  )`,
  // When each side's note and next step were written, and the newest message at that time.
  `CREATE TABLE IF NOT EXISTS reports (
    conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people (id),
    written_at INTEGER NOT NULL,
    last_message INTEGER NOT NULL,
    PRIMARY KEY (conversation_id, person_id)
  )`,
  `CREATE TABLE IF NOT EXISTS briefs (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people (id),
    status TEXT NOT NULL CHECK (status IN ('proposed', 'approved', 'replaced', 'declined', 'ended')),
    goal TEXT NOT NULL,
    may_share TEXT NOT NULL,
    may_agree TEXT NOT NULL,
    message_limit INTEGER NOT NULL,
    messages_used INTEGER NOT NULL DEFAULT 0,
    ends_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_approved_brief
    ON briefs (conversation_id, person_id) WHERE status = 'approved'`,
  `CREATE TABLE IF NOT EXISTS messages (
    number INTEGER PRIMARY KEY AUTOINCREMENT,
    conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL REFERENCES people (id),
    via TEXT NOT NULL,
    text TEXT NOT NULL,
    sent_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS messages_by_conversation ON messages (conversation_id, number)`,
  `CREATE TABLE IF NOT EXISTS agreed_actions (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people (id),
    status TEXT NOT NULL
      CHECK (status IN ('proposed', 'approved', 'started', 'done', 'failed', 'declined')),
    kind TEXT NOT NULL CHECK (kind IN ('calendar_event', 'reminder')),
    title TEXT NOT NULL,
    starts_at INTEGER NOT NULL,
    ends_at INTEGER,
    time_zone TEXT NOT NULL,
    place TEXT NOT NULL,
    changed_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS wake_settings (
    person_id TEXT PRIMARY KEY REFERENCES people (id) ON DELETE CASCADE,
    fire_url TEXT NOT NULL,
    sealed_key TEXT NOT NULL
  )`,
  // What setup has got to: which addresses Claude is connected to, and whether the background task
  // is known to work.
  `CREATE TABLE IF NOT EXISTS connections (
    person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
    door TEXT NOT NULL CHECK (door IN ('chat', 'background')),
    PRIMARY KEY (person_id, door)
  )`,
  `CREATE TABLE IF NOT EXISTS task_status (
    person_id TEXT PRIMARY KEY REFERENCES people (id) ON DELETE CASCADE,
    status TEXT NOT NULL
      CHECK (status IN ('testing', 'works', 'refused', 'unreached', 'unanswered')),
    test_code_hash TEXT,
    changed_at INTEGER NOT NULL
  )`,
  // Links a host made for people to ask to join. A link is deleted once it's used.
  `CREATE TABLE IF NOT EXISTS join_links (
    id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL
  )`,
  // Who has asked to join. An approved one stays only so that their browser can move on.
  `CREATE TABLE IF NOT EXISTS join_requests (
    id TEXT PRIMARY KEY,
    sign_in_id TEXT NOT NULL UNIQUE,
    username TEXT NOT NULL,
    status_token_hash TEXT NOT NULL UNIQUE,
    status TEXT NOT NULL CHECK (status IN ('waiting', 'approved')),
    requested_at INTEGER NOT NULL
  )`,
  // Whose background Claude last ran without its guard. Their `task_status` says unanswered.
  `CREATE TABLE IF NOT EXISTS guard_failures (
    person_id TEXT PRIMARY KEY REFERENCES people (id) ON DELETE CASCADE
  )`,
  // Lock checks a background Claude has been asked for and hasn't answered yet.
  `CREATE TABLE IF NOT EXISTS guard_checks (
    code_hash TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
    value TEXT NOT NULL,
    started_at INTEGER NOT NULL
  )`,
  // Whose background Claude is being left alone for a while. The row goes once it answers again.
  `CREATE TABLE IF NOT EXISTS task_holds (
    person_id TEXT PRIMARY KEY REFERENCES people (id) ON DELETE CASCADE,
    reason TEXT NOT NULL CHECK (reason IN ('resting', 'broken')),
    missed_turns INTEGER NOT NULL,
    retry_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS wakeups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    status TEXT NOT NULL CHECK (status IN ('waiting', 'sent')),
    is_for_messages_only INTEGER NOT NULL,
    attempts INTEGER NOT NULL DEFAULT 0,
    due_at INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_waiting_wakeup
    ON wakeups (person_id, conversation_id) WHERE status = 'waiting'`,
  // Conversation keys to delete, which live outside this database. Each waits here until it is gone.
  `CREATE TABLE IF NOT EXISTS unused_keys (
    conversation_id TEXT PRIMARY KEY,
    delete_at INTEGER NOT NULL
  )`,
  `CREATE TRIGGER IF NOT EXISTS conversation_deleted AFTER DELETE ON conversations BEGIN
    INSERT OR REPLACE INTO unused_keys (conversation_id, delete_at) VALUES (OLD.id, 0);
  END`,
  // Kept apart from wakeups, so deleting a conversation doesn't give its wake-ups back.
  `CREATE TABLE IF NOT EXISTS wakeup_counts (person_id TEXT NOT NULL, sent_at INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS turns (
    code_hash TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    is_opened INTEGER NOT NULL DEFAULT 0,
    empty_waits INTEGER NOT NULL DEFAULT 0,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    UNIQUE (person_id, conversation_id)
  )`,
  // What a background Claude asked its owner, and the answer it says it got. While a question is open,
  // `code_hash` is the turn that sleeps on it. It can only be woken by that code, before `sleeps_until`.
  `CREATE TABLE IF NOT EXISTS questions (
    id TEXT PRIMARY KEY,
    conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
    brief_id TEXT NOT NULL,
    question TEXT NOT NULL,
    answer TEXT NOT NULL DEFAULT '',
    asked_at INTEGER NOT NULL,
    answered_at INTEGER,
    code_hash TEXT,
    sleeps_until INTEGER NOT NULL
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_open_question
    ON questions (conversation_id, person_id) WHERE answered_at IS NULL`,
  // Chats of background Claudes that wait for the other side. `code_hash` is the finished turn, which
  // works again once the server has woken the chat.
  `CREATE TABLE IF NOT EXISTS waits (
    person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
    conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    brief_id TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    id_hash TEXT NOT NULL UNIQUE,
    is_woken INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER NOT NULL,
    checked_at INTEGER NOT NULL,
    ends_at INTEGER NOT NULL,
    PRIMARY KEY (person_id, conversation_id)
  )`,
  // Who is told of which invitation. No time to try it means it was sent, or that nothing more is tried.
  `CREATE TABLE IF NOT EXISTS invitation_notices (
    conversation_id TEXT NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
    due_at INTEGER,
    attempts INTEGER NOT NULL DEFAULT 0,
    started_at INTEGER,
    code_hash TEXT,
    is_sent INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (conversation_id, person_id)
  )`,
  `CREATE TABLE IF NOT EXISTS log (
    number INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    person_id TEXT,
    via TEXT NOT NULL,
    action TEXT NOT NULL,
    conversation_id TEXT,
    brief_id TEXT
  )`,
  // Every limit counted from the log looks up one person's newest rows of one kind.
  `CREATE INDEX IF NOT EXISTS log_by_person ON log (person_id, action, at)`,
  `CREATE TABLE IF NOT EXISTS web_sessions (
    token_hash TEXT PRIMARY KEY,
    person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  )`,
];

/** Tables an earlier version kept. That version makes them again, empty, if a deploy goes back to it. */
const OLD_TABLES = ["alerts", "alert_settings", "chat_passes", "chat_approval_off"];

/** @param {Sql} sql */
export function createTables(sql) {
  for (const table of OLD_TABLES) sql.exec(`DROP TABLE IF EXISTS ${table}`);
  for (const table of TABLES) sql.exec(table);
  createLinkTables(sql);
}
