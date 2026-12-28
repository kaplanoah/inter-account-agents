import { RuleError } from "./core/rule-error.js";
import { isFireUrl, sendWakeup } from "./delivery.js";
import { revokeEveryGrant } from "./doors/oauth.js";
import { askStore, openStore } from "./env.js";
import { writeJoinLinkPage } from "./pages/join-pages.js";
import { writeShareCodePage } from "./pages/share-pages.js";
import { writeInvitePage, writeStartAgainPage } from "./pages/pages.js";
import { findGitHubAccount } from "./github-sign-in.js";
import { sealText } from "./server-keys.js";
import { readReturnPath } from "./sign-in.js";

const MAX_KEY_LENGTH = 500;

/**
 * What a button on the website does. It gives the path to show next, or a page to show at once.
 * @typedef {string | { page: import("./pages/html.js").Page }} NextPage
 *
 * @typedef {object} ActionRequest
 * @property {import("./env.js").Env} env
 * @property {string} origin
 * @property {import("./core/log.js").Actor} actor
 * @property {import("./core/people.js").Person} person
 * @property {(name: string) => string} readField
 * @property {typeof fetch} fetcher
 * @property {(time: number) => string} writeTime
 */

/**
 * Starts the background task once, to show its owner whether it works.
 * @param {ActionRequest} request
 */
async function testTask({ env, actor, fetcher }) {
  const wakeup = await askStore(env, actor, "startTaskTest");
  const result = await sendWakeup(wakeup, env.SERVER_SECRET, fetcher);
  if (result !== "sent") {
    const status = result === "refused" ? "refused" : "unreached";
    await askStore(env, actor, "failTaskTest", { code: wakeup.turnCode, status });
  }
  return "/setup";
}

/**
 * The GitHub account a host typed the username of.
 * @param {ActionRequest} request
 */
async function findFriendAccount({ env, actor, readField, fetcher }) {
  // Checked before asking GitHub, so only the host can make the server look anyone up.
  await askStore(env, actor, "listEveryone");
  return findGitHubAccount(env, readField("username").trim().replace(/^@/, ""), fetcher);
}

/** @type {Record<string, (request: ActionRequest) => Promise<NextPage>>} */
const ACTIONS = {
  pause: async ({ env, actor }) => {
    await askStore(env, actor, "pause");
    return "/conversations";
  },
  unpause: async ({ env, actor }) => {
    await askStore(env, actor, "unpause");
    return "/conversations";
  },
  "approve-brief": async ({ env, actor, readField }) => {
    const brief = await askStore(env, actor, "approveBrief", { briefId: readField("briefId") });
    return `/conversations/${brief.conversationId}`;
  },
  "approve-brief-and-share": async ({ env, actor, readField }) => {
    const input = { briefId: readField("briefId"), sharedText: readField("sharedText") };
    const brief = await askStore(env, actor, "approveBrief", input);
    return `/conversations/${brief.conversationId}`;
  },
  "decline-brief": async ({ env, actor, readField }) => {
    await askStore(env, actor, "declineBrief", { briefId: readField("briefId") });
    return "/conversations";
  },
  "approve-action": async ({ env, actor, readField }) => {
    const { id } = await askStore(env, actor, "approveAction", {
      actionId: readField("actionId"),
      seenAt: Number(readField("seenAt")),
    });
    return `/actions/${id}`;
  },
  "decline-action": async ({ env, actor, readField }) => {
    const actionId = readField("actionId");
    await askStore(env, actor, "declineAction", { actionId });
    return `/actions/${actionId}`;
  },
  "finish-action": async ({ env, actor, readField }) => {
    const actionId = readField("actionId");
    await askStore(env, actor, "finishAction", { actionId, isDone: true });
    return `/actions/${actionId}`;
  },
  "send-message": async ({ env, actor, readField }) => {
    const conversationId = readField("conversationId");
    await askStore(env, actor, "sendMessage", { conversationId, text: readField("text") });
    return `/conversations/${conversationId}`;
  },
  "offer-share": async ({ env, actor, readField }) => {
    const conversationId = readField("conversationId");
    const { requestId } = await askStore(env, actor, "offerShare", { conversationId });
    return `/requests/${requestId}`;
  },
  "make-share-code": async ({ env, actor, person, readField }) => {
    const requestId = readField("requestId");
    const input = { requestId, wanted: readField("wanted") };
    const { code } = await askStore(env, actor, "makeShareCode", input);
    return { page: writeShareCodePage({ code, backTo: `/requests/${requestId}` }, person) };
  },
  "make-invitation-code": async ({ env, actor, person, readField }) => {
    const conversationId = readField("conversationId");
    const { code } = await askStore(env, actor, "makeInvitationCode", { conversationId });
    const backTo = `/conversations/${conversationId}`;
    return { page: writeShareCodePage({ code, backTo }, person) };
  },
  "approve-share": async ({ env, actor, readField }) => {
    const input = { shareId: readField("shareId"), text: readField("text") };
    const { conversationId } = await askStore(env, actor, "approveShare", input);
    return `/conversations/${conversationId}`;
  },
  "answer-request": async ({ env, actor, readField }) => {
    const input = { requestId: readField("requestId"), text: readField("text") };
    const { conversationId } = await askStore(env, actor, "answerRequestYourself", input);
    return `/conversations/${conversationId}`;
  },
  "discard-share": async ({ env, actor, readField }) => {
    const { requestId } = await askStore(env, actor, "discardShare", {
      shareId: readField("shareId"),
    });
    return `/requests/${requestId}`;
  },
  "decline-request": async ({ env, actor, readField }) => {
    const { conversationId } = await askStore(env, actor, "declineRequest", {
      requestId: readField("requestId"),
    });
    return `/conversations/${conversationId}`;
  },
  "remove-shared-note": async ({ env, actor, readField }) => {
    const conversationId = readField("conversationId");
    const input = { conversationId, shareId: readField("shareId") };
    await askStore(env, actor, "removeSharedNote", input);
    return `/conversations/${conversationId}`;
  },
  "stop-conversation": async ({ env, actor, readField }) => {
    const conversationId = readField("conversationId");
    await askStore(env, actor, "stopConversation", { conversationId });
    return `/conversations/${conversationId}`;
  },
  "delete-conversation": async ({ env, actor, readField }) => {
    const conversationId = readField("conversationId");
    await askStore(env, actor, "deleteConversation", { conversationId });
    return "/conversations";
  },
  "save-wake-settings": async (request) => {
    const { env, actor, readField } = request;
    const fireUrl = readField("fireUrl").trim();
    const key = readField("key").trim();
    if (!isFireUrl(fireUrl)) {
      throw new RuleError(
        "bad_fire_url",
        "That isn't a Claude task's Fire URL.",
        "Copy the Fire URL from the task's API trigger again. It starts with https://api.anthropic.com/v1/claude_code/routines/ and ends with /fire.",
      );
    }
    if (!/^[\x21-\x7e]+$/.test(key) || key.length > MAX_KEY_LENGTH) {
      throw new RuleError(
        "bad_key",
        "That isn't a task's token.",
        "In the task's API trigger, generate a new token, and paste it with the Fire URL.",
      );
    }
    const sealedKey = await sealText(key, {
      serverSecret: env.SERVER_SECRET,
      use: "wake-key",
      owner: actor.personId,
    });
    await askStore(env, actor, "saveWakeSettings", { fireUrl, sealedKey });
    return testTask(request);
  },
  "test-task": testTask,
  "forget-wake-settings": async ({ env, actor }) => {
    await askStore(env, actor, "forgetWakeSettings");
    return "/setup";
  },
  disconnect: async ({ env, origin, actor }) => {
    await revokeEveryGrant(env, origin, actor.personId);
    await askStore(env, actor, "forgetConnections");
    return "/setup";
  },
  "ask-start-setup-again": async ({ person }) => ({ page: writeStartAgainPage(person) }),
  "start-setup-again": async ({ env, origin, actor }) => {
    // First, so that if it fails, nothing has changed and they can try again.
    await revokeEveryGrant(env, origin, actor.personId);
    await askStore(env, actor, "startSetupAgain");
    return "/setup";
  },
  "sign-out-everywhere": async ({ env, actor }) => {
    await askStore(env, actor, "endEverySession");
    return "/";
  },
  "pause-server": async ({ env, actor }) => {
    await askStore(env, actor, "setServerPaused", { isPaused: true });
    return "/people";
  },
  "unpause-server": async ({ env, actor }) => {
    await askStore(env, actor, "setServerPaused", { isPaused: false });
    return "/people";
  },
  "set-conversation-life": async ({ env, actor, readField }) => {
    await askStore(env, actor, "setLifeDays", { days: Number(readField("days")) });
    return "/people";
  },
  "find-person": async (request) => {
    const { username } = await findFriendAccount(request);
    return { page: writeInvitePage({ username, name: request.readField("name") }, request.person) };
  },
  "invite-person": async (request) => {
    const { env, actor, readField } = request;
    const { signInId, username } = await findFriendAccount(request);
    await askStore(env, actor, "invitePerson", { signInId, username, name: readField("name") });
    return "/people";
  },
  "make-join-link": async ({ env, origin, actor, person, writeTime }) => {
    const { token, expiresAt } = await askStore(env, actor, "makeJoinLink");
    // In the query, which the live logs may leave out. A link that leaks still lets nobody in.
    const link = `${origin}/join?${new URLSearchParams({ link: token })}`;
    return { page: writeJoinLinkPage({ link, expiresAt: writeTime(expiresAt) }, person) };
  },
  "cancel-join-link": async ({ env, actor, readField }) => {
    await askStore(env, actor, "cancelJoinLink", { linkId: readField("linkId") });
    return "/people";
  },
  "approve-join-request": async ({ env, actor, readField }) => {
    const input = { requestId: readField("requestId"), name: readField("name") };
    await askStore(env, actor, "approveJoinRequest", input);
    return "/people";
  },
  "decline-join-request": async ({ env, actor, readField }) => {
    await askStore(env, actor, "declineJoinRequest", { requestId: readField("requestId") });
    return "/people";
  },
  "remove-person": async ({ env, origin, actor, readField }) => {
    const personId = readField("personId");
    // Removal takes effect here. If revoking their tokens fails, joining again revokes them.
    await askStore(env, actor, "removePerson", { personId });
    await revokeEveryGrant(env, origin, personId);
    return "/people";
  },
};

/**
 * Does what a signed-in person's button asks, and gives what to show next. Null means there is no
 * such button.
 * @param {string} name
 * @param {URLSearchParams} form
 * @param {{ env: import("./env.js").Env, origin: string, person: import("./core/people.js").Person, fetcher: typeof fetch, writeTime: (time: number) => string }} request
 */
export async function runAction(name, form, { env, origin, person, fetcher, writeTime }) {
  const readField = (/** @type {string} */ field) => {
    const value = form.get(field);
    if (value === null) {
      throw new RuleError(
        "missing_field",
        `The ${field} is missing.`,
        "Go back, reload the page, and fill in the form again.",
      );
    }
    return value;
  };
  if (name === "accept-privacy") {
    // Joining makes a person's tokens work, so any left from an earlier time here must go first.
    if (person.status !== "active") await revokeEveryGrant(env, origin, person.id);
    await openStore(env).acceptPrivacy(person.id);
    return readReturnPath(readField("returnTo"), origin);
  }
  if (!Object.hasOwn(ACTIONS, name)) return null;
  const actor = { personId: person.id, via: /** @type {const} */ ("page") };
  return ACTIONS[name]({ env, origin, actor, person, readField, fetcher, writeTime });
}
