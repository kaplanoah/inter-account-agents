const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/** Every limit the server enforces. Change one here and every door follows it. */
export const LIMITS = {
  messageLength: 4000,
  topicLength: 120,
  briefPartLength: 1000,
  noteLength: 2000,
  // As long as a message, so that people read all of what they approve.
  shareLength: 4000,
  shareWantedLength: 500,
  // A background Claude gets all of its owner's notes in one answer, which has to stay under the
  // 50,000 characters that `turnMessagesLength` is about.
  sharedNotesLength: 30_000,
  // A friend can make a background Claude ask, so this stays low enough that people read each one.
  requestLength: 200,
  requestsPerConversationPerDay: 3,
  // How many of the requests its owner turned down a background Claude is reminded of.
  declinedRequestsShown: 20,
  shareCodeMs: DAY_MS,
  // How long a chat's draft waits for its owner.
  draftShareMs: DAY_MS,
  actionPartLength: 100,
  maxActionAheadMs: 366 * DAY_MS,
  maxActionLengthMs: DAY_MS,
  // How long a yes to an action lasts if nobody's Claude picks it up.
  actionApprovalMs: DAY_MS,
  nameLength: 40,
  defaultMessagesPerBrief: 30,
  maxMessagesPerBrief: 100,
  defaultBriefDays: 7,
  maxBriefDays: 30,
  // Drafts and unfinished conversations one person may have open.
  maxOpenConversationsPerPerson: 20,
  // Each one stores a key, and Cloudflare allows only so many of those a day for the whole server.
  newConversationsPerPersonPerDay: 20,
  // Enough to fix a few typing mistakes, and too few to find out who is here.
  friendLookupsPerPersonPerDay: 10,
  // How long a friend has to use the link a host sent, and the host to answer their request.
  joinLinkMs: 3 * DAY_MS,
  joinRequestMs: 7 * DAY_MS,
  maxJoinLinks: 10,
  // Each one uses the person's Claude plan, so this starts low: one full conversation, and a little room.
  wakeupsPerPersonPerDay: 20,
  maxWakeupAttempts: 5,
  // A wake-up attempt that never reported back is tried again after this long.
  deliveryLeaseMs: 2 * MINUTE_MS,
  // How long a woken Claude has to start, and then to finish.
  turnStartMs: 15 * MINUTE_MS,
  turnLengthMs: 30 * MINUTE_MS,
  // How long a tested task has to report back before its owner is told what to check.
  taskTestMs: 5 * MINUTE_MS,
  // How long an open turn may be silent before a new message wakes a fresh session instead.
  turnSilenceMs: 3 * MINUTE_MS,
  // How long to leave a Claude that stopped answering, after its first miss, its second, and so on.
  missedTurnRetryMs: [HOUR_MS, 5 * HOUR_MS, DAY_MS],
  maxEmptyWaitsPerTurn: 4,
  // The same text sent again this soon is a retry, not a second message.
  repeatedMessageMs: MINUTE_MS,
  messagesPerRead: 100,
  // Claude Code saves an answer over 50,000 characters to a file, which a background Claude may not
  // open. The rest is room for the rules and the brief.
  turnMessagesLength: 38_000,
  // How long the other side has to write its report once one side is done.
  closingMs: DAY_MS,
  // How long after its last brief ends a conversation can still be renewed.
  renewalGraceMs: 3 * DAY_MS,
  proposalLifeMs: 7 * DAY_MS,
  // How long a conversation is kept after it ends, and what the host may choose instead.
  defaultConversationLifeDays: 180,
  minConversationLifeDays: 30,
  maxConversationLifeDays: 365,
  // How long to wait before trying again to delete a conversation's key.
  keyRetryMs: 5 * MINUTE_MS,
  logLifeMs: 90 * DAY_MS,
  deliveryRecordLifeMs: 2 * DAY_MS,
  webSessionMs: 7 * DAY_MS,
};
