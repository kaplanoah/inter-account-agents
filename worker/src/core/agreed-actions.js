import { randomUUID } from "node:crypto";
import { encryptContent, readContent, requireReadable } from "./content.js";
import { LIMITS } from "./limits.js";
import { recordInLog } from "./log.js";
import { findPerson, isServerPaused } from "./people.js";
import { checkPlainText, hasLink } from "./plain-text.js";
import { RuleError } from "./rule-error.js";

/**
 * Something two Claudes agreed on that one person's own Claude can then do, once that person says
 * yes to exactly this. It has a few fixed kinds and fields, because its words come out of a
 * conversation with someone else.
 * @typedef {import("./log.js").Context} Context
 * @typedef {import("./log.js").Actor} Actor
 * @typedef {"calendar_event" | "reminder"} ActionKind
 * @typedef {"proposed" | "approved" | "started" | "done" | "failed" | "declined"} ActionStatus
 * @typedef {{ kind: ActionKind, title: string, startsAt: string, endsAt?: string, timeZone: string, place?: string }} ActionDraft
 * @typedef {{ id: string, conversationId: string, status: ActionStatus, isExpired: boolean, kind: ActionKind, title: string, startsAt: number, endsAt: number | null, timeZone: string, place: string, changedAt: number }} AgreedAction
 */

/** @type {ActionKind[]} */
const KINDS = ["calendar_event", "reminder"];

/** Where a person can still say yes: at first, and again when an earlier yes led nowhere. @type {ActionStatus[]} */
const APPROVABLE = ["proposed", "approved", "started", "failed"];

const EXACT_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(Z|[+-]\d{2}:\d{2})$/;

/**
 * @param {string} message
 * @param {string} next
 */
const refuseAction = (message, next) => new RuleError("bad_action", message, next);

/**
 * @param {unknown} value
 * @param {string} name
 */
function readTime(value, name) {
  const time = typeof value === "string" && EXACT_TIME.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(time)) {
    throw refuseAction(
      `The action's ${name} isn't an exact time.`,
      "Write it with its offset, like 2027-01-05T19:00:00-05:00, and send it again.",
    );
  }
  return time;
}

/**
 * One line of an action. Calendars turn addresses into links, so nothing that looks like one gets in.
 * @param {unknown} value
 * @param {{ name: string, isOptional?: boolean }} rule
 */
function checkActionPart(value, rule) {
  const text = checkPlainText(value, {
    ...rule,
    maxLength: LIMITS.actionPartLength,
    isOneLine: true,
  });
  if (hasLink(text)) {
    throw refuseAction(
      `The ${rule.name} holds something that looks like a link.`,
      "Write it without web or email addresses, with a space after any full stop. If your account owner needs the link, put it in your note.",
    );
  }
  return text;
}

/** @param {unknown} value */
function checkTimeZone(value) {
  try {
    if (typeof value !== "string" || value === "") throw new RangeError();
    return new Intl.DateTimeFormat("en-US", { timeZone: value }).resolvedOptions().timeZone;
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw refuseAction(
      "The action's time zone isn't one.",
      "Write it like America/New_York, and send it again.",
    );
  }
}

/**
 * @param {ActionDraft} draft
 * @param {number} now
 */
function checkDraft(draft, now) {
  if (!KINDS.includes(draft.kind)) {
    throw refuseAction(
      "There is no such kind of action.",
      `Use ${KINDS.join(" or ")}. Put anything else in your note, for your account owner to do.`,
    );
  }
  const startsAt = readTime(draft.startsAt, "start");
  const endsAt = draft.endsAt === undefined ? null : readTime(draft.endsAt, "end");
  if (startsAt <= now || startsAt > now + LIMITS.maxActionAheadMs) {
    throw refuseAction(
      "The action has to start within the next year.",
      "Check the date, and send it again.",
    );
  }
  if (endsAt !== null && (endsAt <= startsAt || endsAt > startsAt + LIMITS.maxActionLengthMs)) {
    throw refuseAction(
      "The action has to end after it starts, and within a day.",
      "Check both times, and send it again.",
    );
  }
  return {
    kind: draft.kind,
    title: checkActionPart(draft.title, { name: "action's title" }),
    startsAt,
    endsAt,
    timeZone: checkTimeZone(draft.timeZone),
    place: checkActionPart(draft.place, { name: "action's place", isOptional: true }),
  };
}

/**
 * Refuses an action that was suggested before, also if it was declined, and one too many. A conversation
 * can go on for months, and each new one asks for its owner's attention.
 * @param {Context} context
 * @param {{ conversationId: string, personId: string }} side
 * @param {ReturnType<typeof checkDraft>} action
 */
function checkNew(context, { conversationId, personId }, action) {
  const upcoming = context.sql
    .exec(
      "SELECT * FROM agreed_actions WHERE conversation_id = ? AND person_id = ? AND starts_at > ?",
      conversationId,
      personId,
      context.now,
    )
    .toArray()
    .map((row) => readRow(context, row));
  const isRepeat = upcoming.some(
    ({ kind, title, startsAt, endsAt, place }) =>
      kind === action.kind &&
      title.toLowerCase() === action.title.toLowerCase() &&
      startsAt === action.startsAt &&
      endsAt === action.endsAt &&
      place.toLowerCase() === action.place.toLowerCase(),
  );
  if (isRepeat) {
    throw refuseAction(
      "Your account owner already has exactly this action, or has decided on it.",
      "Call finish_turn again without the action. If nothing else is new since your last report, use outcome waiting.",
    );
  }
  const waiting = upcoming.filter(({ status }) => APPROVABLE.includes(status));
  if (waiting.length >= LIMITS.maxWaitingActions) {
    throw refuseAction(
      `${waiting.length} actions from this conversation already wait for your account owner, which is the most there can be.`,
      "Call finish_turn again without the action. Put its details in next_step, and say that they have to decide on the others first.",
    );
  }
}

/**
 * Writes down what someone's background Claude suggests doing. Nothing happens until they approve.
 * @param {Context} context
 * @param {Actor} actor
 * @param {string} conversationId
 * @param {ActionDraft} draft
 */
export function proposeAction(context, actor, conversationId, draft) {
  const { sql, now } = context;
  const action = checkDraft(draft, now);
  checkNew(context, { conversationId, personId: actor.personId }, action);
  const id = randomUUID();
  const place = { conversationId, ownerId: id };
  sql.exec(
    `INSERT INTO agreed_actions (id, conversation_id, person_id, status, kind, title, starts_at,
       ends_at, time_zone, place, changed_at)
     VALUES (?, ?, ?, 'proposed', ?, ?, ?, ?, ?, ?, ?)`,
    id,
    conversationId,
    actor.personId,
    action.kind,
    encryptContent(context, { ...place, column: "title" }, action.title),
    action.startsAt,
    action.endsAt,
    action.timeZone,
    encryptContent(context, { ...place, column: "place" }, action.place),
    now,
  );
  recordInLog(context, actor, "propose_action", { conversationId });
}

/**
 * @param {import("./schema.js").Row} row
 * @param {"title" | "place"} column
 */
const placeAction = (row, column) => ({
  conversationId: row.conversation_id,
  column,
  ownerId: row.id,
});

/**
 * @param {Context} context
 * @param {import("./schema.js").Row} row
 * @returns {AgreedAction}
 */
const readRow = (context, row) => ({
  id: row.id,
  conversationId: row.conversation_id,
  status:
    row.status === "approved" && row.changed_at + LIMITS.actionApprovalMs <= context.now
      ? "proposed"
      : row.status,
  isExpired: row.starts_at <= context.now,
  kind: row.kind,
  title: readContent(context, placeAction(row, "title"), row.title),
  startsAt: row.starts_at,
  endsAt: row.ends_at,
  timeZone: row.time_zone,
  place: readContent(context, placeAction(row, "place"), row.place),
  changedAt: row.changed_at,
});

/**
 * One of the asker's own actions. Nobody can read anyone else's.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ actionId: string }} input
 */
export function readAction(context, actor, { actionId }) {
  const [row] = context.sql
    .exec("SELECT * FROM agreed_actions WHERE id = ? AND person_id = ?", actionId, actor.personId)
    .toArray();
  if (row === undefined) {
    throw new RuleError(
      "not_found",
      "You have no action with that id.",
      "Its conversation may have been deleted. If you still want it, add it yourself.",
    );
  }
  return readRow(context, row);
}

/**
 * Actions that still need their owner, or their owner's Claude.
 * @param {Context} context
 * @param {Actor} actor
 */
export function listOpenActions(context, actor) {
  return context.sql
    .exec(
      "SELECT * FROM agreed_actions WHERE person_id = ? AND starts_at > ? ORDER BY starts_at",
      actor.personId,
      context.now,
    )
    .toArray()
    .map((row) => readRow(context, row))
    .filter(({ status }) => APPROVABLE.includes(status));
}

/**
 * @param {Context} context
 * @param {AgreedAction} action
 * @param {ActionStatus} status
 */
function saveStatus({ sql, now }, { id }, status) {
  sql.exec("UPDATE agreed_actions SET status = ?, changed_at = ? WHERE id = ?", status, now, id);
}

/**
 * @param {Context} context
 * @param {Actor} actor
 */
function checkNothingPaused(context, { personId }) {
  if (isServerPaused(context)) {
    throw new RuleError(
      "server_paused",
      "The host has switched everything off for now.",
      "Try again once they switch it back on, or add it yourself.",
    );
  }
  if (findPerson(context, personId)?.isPaused) {
    throw new RuleError(
      "paused",
      "Your off switch is on.",
      "Turn your Claude back on at the server's website, then try again.",
    );
  }
}

/** @param {AgreedAction} action */
function checkNotExpired({ isExpired }) {
  if (isExpired) {
    throw new RuleError(
      "action_expired",
      "That time has already passed.",
      "Nothing more is needed. To arrange a new time, start a new conversation.",
    );
  }
}

/**
 * A person's yes to exactly one action, as it stood when they were asked. It lets their own Claude
 * do it once, and the same yes sent again doesn't count twice.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ actionId: string, seenAt: number }} input
 */
export function approveAction(context, actor, { actionId, seenAt }) {
  checkNothingPaused(context, actor);
  const action = readAction(context, actor, { actionId });
  checkNotExpired(action);
  if (!APPROVABLE.includes(action.status)) {
    throw new RuleError(
      "already_decided",
      action.status === "done" ? "That is already done." : "You already said no to that.",
      "Nothing more is needed. If you want it after all, add it yourself.",
    );
  }
  requireReadable(context, action.conversationId);
  if (action.status === "approved") return action;
  if (action.changedAt !== seenAt) {
    throw new RuleError(
      "action_changed",
      "This has moved on since you were asked.",
      "Open it again under Conversations to see where it stands, and decide there.",
    );
  }
  saveStatus(context, action, "approved");
  recordInLog(context, actor, "approve_action", { conversationId: action.conversationId });
  return readAction(context, actor, { actionId });
}

/**
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ actionId: string }} input
 */
export function declineAction(context, actor, { actionId }) {
  const action = readAction(context, actor, { actionId });
  if (!APPROVABLE.includes(action.status)) return;
  saveStatus(context, action, "declined");
  recordInLog(context, actor, "decline_action", { conversationId: action.conversationId });
}

/**
 * Uses up a person's yes and hands their own Claude what to do. A second try needs a second yes,
 * so nothing is done twice unnoticed.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ actionId: string }} input
 */
export function startAction(context, actor, { actionId }) {
  checkNothingPaused(context, actor);
  const action = readAction(context, actor, { actionId });
  checkNotExpired(action);
  if (action.status !== "approved") {
    throw new RuleError(
      "not_approved",
      "Your account owner hasn't approved this, or their approval was already used.",
      "Ask them to open the action's page on the server's website and decide there.",
    );
  }
  requireReadable(context, action.conversationId);
  saveStatus(context, action, "started");
  recordInLog(context, actor, "start_action", { conversationId: action.conversationId });
  return action;
}

/**
 * How it went, from the Claude that did it or from the person themselves.
 * @param {Context} context
 * @param {Actor} actor
 * @param {{ actionId: string, isDone: boolean }} input
 */
export function finishAction(context, actor, { actionId, isDone }) {
  const action = readAction(context, actor, { actionId });
  const isUnderWay = action.status === "started" || action.status === "failed";
  // A person can say they did it themselves at any point; a Claude only after it was allowed to.
  if (!isUnderWay && !(actor.via === "page" && APPROVABLE.includes(action.status))) {
    throw new RuleError(
      "not_started",
      "That action isn't under way.",
      "Look at its page on the server's website to see where it stands.",
    );
  }
  saveStatus(context, action, isDone ? "done" : "failed");
  recordInLog(context, actor, isDone ? "finish_action" : "fail_action", {
    conversationId: action.conversationId,
  });
}
