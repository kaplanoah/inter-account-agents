const MINUTE_MS = 60_000;
export const HOUR_MS = 60 * MINUTE_MS;
export const DAY_MS = 24 * HOUR_MS;

/**
 * What a brief stores when nobody gave it a limit or an end date. They are the largest numbers that
 * are safe to count with and to write as a date, so the version before this one can read them too.
 */
export const NO_MESSAGE_LIMIT = Number.MAX_SAFE_INTEGER;
export const NO_END = 8.64e15;

/** Every limit the server enforces. Change one here and every door follows it. */
export const LIMITS = {
  messageLength: 4000,
  topicLength: 120,
  briefPartLength: 1000,
  noteLength: 2000,
  // What fits in a phone's notification. The lock refuses a longer one too.
  questionLength: 150,
  // How long a background Claude can wait for its owner to reply in its own chat.
  questionSleepMs: DAY_MS,
  // How long a background Claude's chat can wait for the other side. Claude Code stops asking after
  // seven days.
  waitMs: 6 * DAY_MS,
  // Claude asks every half minute. After this long without that, a new chat starts instead.
  waitSilenceMs: 3 * MINUTE_MS,
  // Each asks 2,880 times a day, and Cloudflare's free plan allows 100,000 requests a day. Without
  // room for the rest, the off switch wouldn't answer either.
  maxWaitsPerPerson: 5,
  maxWaits: 20,
  actionPartLength: 100,
  maxActionAheadMs: 366 * DAY_MS,
  maxActionLengthMs: DAY_MS,
  // Suggested to one person in one conversation, and not decided yet.
  maxWaitingActions: 5,
  // How long after telling someone's phone of a report in a conversation the next one stays silent.
  reportNoticeGapMs: 30 * MINUTE_MS,
  // How long a yes to an action lasts if nobody's Claude picks it up.
  actionApprovalMs: DAY_MS,
  nameLength: 40,
  // A brief has neither unless its owner asks for one.
  maxMessagesPerBrief: 250,
  maxBriefDays: 30,
  // How long someone has to answer an invitation.
  invitationLifeMs: 30 * DAY_MS,
  // Drafts and unfinished conversations one person may have open.
  maxOpenConversationsPerPerson: 20,
  // Each one stores a key, and Cloudflare allows only so many of those a day for the whole server.
  newConversationsPerPersonPerDay: 20,
  // Enough to fix a few typing mistakes, and too few to find out who is here.
  friendLookupsPerPersonPerDay: 10,
  // How long someone has to use the link a host sent, and the host to answer their request.
  joinLinkMs: 3 * DAY_MS,
  joinRequestMs: 7 * DAY_MS,
  maxJoinLinks: 10,
  // Each one uses the person's Claude plan. These only pause a conversation, and it goes on by itself.
  // Claude itself refuses a task's start after 30 an hour, so the server stops a little before that.
  wakeupsPerPersonPerHour: 25,
  wakeupsPerPersonPerDay: 150,
  // Four for each start, and more than a person sends by hand. Each message changes several rows, and
  // Cloudflare's free plan allows 100,000 changed rows a day for the whole server.
  messagesPerPersonPerHour: 100,
  messagesPerPersonPerDay: 500,
  // A background Claude starts only with room for this many, or it would start again for each place.
  messagesFreeToStart: 10,
  // The same refusal is logged once in this time, so that asking over and over writes next to nothing.
  refusalLogGapMs: MINUTE_MS,
  // Enough for a few invitations, and too few to fill someone's phone.
  invitationNoticesPerPersonPerDay: 3,
  maxNoticeAttempts: 3,
  noticeRetryMs: HOUR_MS,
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
  // How much of that the owner's earlier answers may take.
  turnAnswersLength: 8000,
  // How long the other side has to write its report once one side is done.
  closingMs: DAY_MS,
  // How long after its last brief ends a conversation can still be renewed.
  renewalGraceMs: 3 * DAY_MS,
  proposalLifeMs: 7 * DAY_MS,
  // How long each message is kept, and a conversation after it ends, and what the host may choose
  // instead.
  defaultConversationLifeDays: 180,
  minConversationLifeDays: 30,
  maxConversationLifeDays: 365,
  // How long to wait before trying again to delete a conversation's key.
  keyRetryMs: 5 * MINUTE_MS,
  logLifeMs: 90 * DAY_MS,
  deliveryRecordLifeMs: 2 * DAY_MS,
  webSessionMs: 7 * DAY_MS,
};
