/**
 * What the database holds about links to other systems. They have tables of their own, because the
 * others are for people: a linked system can't sign in, and an earlier version of the server, put back
 * after a bad deploy, must not start anyone's Claude for one.
 *
 * Kinds and reasons are checked in the code and not here, since a table that's live is never altered.
 * @typedef {import("../core/schema.js").Sql} Sql
 */
const TABLES = [
  // A link that ended keeps its messages until its owner deletes it.
  `CREATE TABLE IF NOT EXISTS links (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
    name TEXT NOT NULL COLLATE NOCASE,
    thread_id TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    ended_at INTEGER
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_link_by_name ON links (name) WHERE ended_at IS NULL`,
  // What both owners confirmed. A new key or address is a new row, so a stolen key can be replaced
  // without losing the link's messages.
  `CREATE TABLE IF NOT EXISTS link_confirmations (
    number INTEGER PRIMARY KEY AUTOINCREMENT,
    link_id TEXT NOT NULL REFERENCES links (id) ON DELETE CASCADE,
    terms_version INTEGER NOT NULL,
    address TEXT NOT NULL,
    sender TEXT NOT NULL,
    receiver TEXT NOT NULL,
    public_key TEXT NOT NULL,
    other_sign_in_id TEXT NOT NULL,
    confirmed_at INTEGER NOT NULL,
    ended_at INTEGER
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_confirmation
    ON link_confirmations (link_id) WHERE ended_at IS NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_link_by_key
    ON link_confirmations (public_key) WHERE ended_at IS NULL`,
  // Which of the server's own keys the other owner confirmed. It must not sign with any other.
  `CREATE TABLE IF NOT EXISTS link_own_keys (
    confirmation INTEGER PRIMARY KEY REFERENCES link_confirmations (number) ON DELETE CASCADE,
    own_key TEXT NOT NULL
  )`,
  // What both owners are asked to confirm. Only the last three columns ever change.
  `CREATE TABLE IF NOT EXISTS link_offers (
    id TEXT PRIMARY KEY,
    link_id TEXT NOT NULL REFERENCES links (id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    terms_version INTEGER NOT NULL,
    name TEXT NOT NULL,
    address TEXT NOT NULL,
    public_key TEXT NOT NULL,
    own_name TEXT NOT NULL,
    own_address TEXT NOT NULL,
    own_key TEXT NOT NULL,
    other_sign_in_id TEXT NOT NULL,
    other_username TEXT NOT NULL,
    made_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    other_confirmed_at INTEGER,
    ended_at INTEGER,
    end_reason TEXT
  )`,
  `CREATE UNIQUE INDEX IF NOT EXISTS one_open_offer ON link_offers (link_id) WHERE ended_at IS NULL`,
  // One row for each reason, so ending one pause leaves the others.
  `CREATE TABLE IF NOT EXISTS link_pauses (
    link_id TEXT NOT NULL REFERENCES links (id) ON DELETE CASCADE,
    reason TEXT NOT NULL,
    started_at INTEGER NOT NULL,
    PRIMARY KEY (link_id, reason)
  )`,
  // `body` is the whole signed message, encrypted. Its own times and numbers are the sender's word, so
  // sorting and deleting go by `number` and `stored_at`.
  `CREATE TABLE IF NOT EXISTS link_messages (
    number INTEGER PRIMARY KEY AUTOINCREMENT,
    link_id TEXT NOT NULL REFERENCES links (id) ON DELETE CASCADE,
    direction TEXT NOT NULL,
    message_id TEXT NOT NULL,
    body TEXT NOT NULL,
    stored_at INTEGER NOT NULL,
    UNIQUE (link_id, direction, message_id)
  )`,
  `CREATE INDEX IF NOT EXISTS link_messages_by_link ON link_messages (link_id, number)`,
  // Old rows are looked for often, and without an index every row would be read each time.
  `CREATE INDEX IF NOT EXISTS link_messages_by_age ON link_messages (stored_at)`,
  // Messages on their way out. `confirmation` is what both owners had confirmed when it was signed.
  `CREATE TABLE IF NOT EXISTS link_sendings (
    number INTEGER PRIMARY KEY REFERENCES link_messages (number) ON DELETE CASCADE,
    link_id TEXT NOT NULL REFERENCES links (id) ON DELETE CASCADE,
    confirmation INTEGER NOT NULL,
    status TEXT NOT NULL,
    reason TEXT,
    attempts INTEGER NOT NULL,
    due_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS link_sendings_by_status ON link_sendings (status, link_id, due_at)`,
  // The last number this side gave a message. It stays when the messages go, or it would start over.
  `CREATE TABLE IF NOT EXISTS link_sequences (
    link_id TEXT PRIMARY KEY REFERENCES links (id) ON DELETE CASCADE,
    last INTEGER NOT NULL
  )`,
  // Which messages have come, for as long as each could come again.
  `CREATE TABLE IF NOT EXISTS link_message_ids (
    link_id TEXT NOT NULL REFERENCES links (id) ON DELETE CASCADE,
    message_id TEXT NOT NULL,
    hash TEXT NOT NULL,
    receipt_id TEXT NOT NULL,
    keep_until INTEGER NOT NULL,
    PRIMARY KEY (link_id, message_id)
  )`,
  `CREATE INDEX IF NOT EXISTS link_message_ids_by_age ON link_message_ids (keep_until)`,
  // What happened on each link, never any words. It outlives the link, and limits are counted from it.
  `CREATE TABLE IF NOT EXISTS link_log (
    number INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    link_id TEXT NOT NULL,
    via TEXT NOT NULL,
    action TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS link_log_by_link ON link_log (link_id, action, at)`,
  `CREATE INDEX IF NOT EXISTS link_log_by_age ON link_log (at)`,
  // Keys to delete, which live outside this database.
  `CREATE TABLE IF NOT EXISTS link_unused_keys (
    link_id TEXT PRIMARY KEY,
    delete_at INTEGER NOT NULL
  )`,
  `CREATE TRIGGER IF NOT EXISTS link_deleted AFTER DELETE ON links BEGIN
    INSERT OR REPLACE INTO link_unused_keys (link_id, delete_at) VALUES (OLD.id, 0);
  END`,
  // Marks that show whether the database was put back to an earlier time: see link-restores.js.
  `CREATE TABLE IF NOT EXISTS link_marks (
    number INTEGER PRIMARY KEY AUTOINCREMENT,
    mark TEXT NOT NULL UNIQUE,
    made_at INTEGER NOT NULL
  )`,
  // Links whose messages start their owner's background Claude. `read_to` is the last message that it
  // got, and `starts_alone` counts its starts since the owner last did something there.
  `CREATE TABLE IF NOT EXISTS link_answering (
    link_id TEXT PRIMARY KEY REFERENCES links (id) ON DELETE CASCADE,
    started_at INTEGER NOT NULL,
    read_to INTEGER NOT NULL,
    starts_alone INTEGER NOT NULL,
    attempts INTEGER NOT NULL,
    retry_at INTEGER NOT NULL
  )`,
  // The one turn on each link. It's tied to what was confirmed and to the Instructions at its start.
  `CREATE TABLE IF NOT EXISTS link_turns (
    link_id TEXT PRIMARY KEY REFERENCES link_answering (link_id) ON DELETE CASCADE,
    person_id TEXT NOT NULL REFERENCES people (id) ON DELETE CASCADE,
    code_hash TEXT NOT NULL UNIQUE,
    confirmation INTEGER NOT NULL,
    instructions_key_id TEXT,
    read_from INTEGER NOT NULL,
    is_opened INTEGER NOT NULL,
    has_answered INTEGER NOT NULL,
    empty_waits INTEGER NOT NULL,
    sent_hashes TEXT NOT NULL,
    last_seen_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
  // The last report of a background Claude to its owner, encrypted.
  `CREATE TABLE IF NOT EXISTS link_reports (
    link_id TEXT PRIMARY KEY REFERENCES links (id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    made_at INTEGER NOT NULL
  )`,
  // Each person's own Instructions: see instructions.js. Every version has a key of its own.
  `CREATE TABLE IF NOT EXISTS instructions (
    person_id TEXT PRIMARY KEY REFERENCES people (id) ON DELETE CASCADE,
    key_id TEXT NOT NULL UNIQUE,
    body TEXT NOT NULL,
    changed_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS instruction_unused_keys (
    key_id TEXT PRIMARY KEY,
    delete_at INTEGER NOT NULL
  )`,
  `CREATE TRIGGER IF NOT EXISTS instructions_changed AFTER UPDATE OF key_id ON instructions BEGIN
    INSERT OR REPLACE INTO instruction_unused_keys (key_id, delete_at) VALUES (OLD.key_id, 0);
  END`,
  `CREATE TRIGGER IF NOT EXISTS instructions_deleted AFTER DELETE ON instructions BEGIN
    INSERT OR REPLACE INTO instruction_unused_keys (key_id, delete_at) VALUES (OLD.key_id, 0);
  END`,
];

/** @param {Sql} sql */
export function createLinkTables(sql) {
  for (const table of TABLES) sql.exec(table);
}
