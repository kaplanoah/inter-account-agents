import { RuleError } from "./core/rule-error.js";
import { isFireUrl, sendWakeup } from "./delivery.js";
import { revokeEveryGrant } from "./doors/oauth.js";
import { askAboutSystems, askStore, openStore } from "./env.js";
import { fetchSystemFacts } from "./link/link-card.js";
import { writeOfferAddress } from "./link/offer-door.js";
import { openOwnKey, readOwnSystem } from "./link/own-system.js";
import { writeJoinLinkPage } from "./pages/join-pages.js";
import { writeOfferMadePage } from "./pages/system-pages.js";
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

/**
 * Asks the other owner to confirm a system: a new one, or another key or address of one that's there.
 * @param {ActionRequest} request
 * @param {{ linkId?: string, linkName: string, account: import("./link/link-offers.js").Account }} link
 */
async function offerSystem(request, { linkId, linkName, account }) {
  const { env, origin, actor, person, readField, fetcher, writeTime } = request;
  const { token, offer } = await askAboutSystems(env, actor, "offerLink", {
    linkId,
    linkName,
    own: await readOwnSystem(origin, env),
    other: await fetchSystemFacts(readField("address").trim(), fetcher),
    otherAccount: account,
  });
  const page = writeOfferMadePage(offer, {
    host: person,
    link: writeOfferAddress(origin, token),
    writeTime,
  });
  return { page };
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
  "stop-conversation": async ({ env, actor, readField }) => {
    const conversationId = readField("conversationId");
    const { isDeleted } = await askStore(env, actor, "stopConversation", { conversationId });
    return isDeleted ? "/conversations" : `/conversations/${conversationId}`;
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
    return "/people#everyone";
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
  "link-system": async (request) => {
    const account = await findFriendAccount(request);
    return offerSystem(request, { linkName: request.readField("name"), account });
  },
  "link-system-again": async (request) => {
    const { env, actor, readField } = request;
    const linkId = readField("linkId");
    // The account stays the one that confirmed before, so nobody else gets the link's messages.
    const { name, account } = await askAboutSystems(env, actor, "readSystem", { linkId });
    return offerSystem(request, { linkId, linkName: name, account });
  },
  "confirm-system": async ({ env, actor, readField }) => {
    const { publicKey: ownKey } = await openOwnKey(env.SERVER_SECRET);
    const input = { offerId: readField("offerId"), shownHash: readField("shownHash"), ownKey };
    await askAboutSystems(env, actor, "acceptOffer", input);
    return `/systems/${readField("linkId")}`;
  },
  "cancel-system-offer": async ({ env, actor, readField }) => {
    const linkId = readField("linkId");
    await askStore(env, actor, "cancelSystemOffer", { linkId });
    return `/systems/${linkId}`;
  },
  "let-claude-answer": async ({ env, actor, readField }) => {
    const linkId = readField("linkId");
    await askAboutSystems(env, actor, "letSystemBeAnswered", { linkId });
    return `/systems/${linkId}/messages`;
  },
  "stop-answering": async ({ env, actor, readField }) => {
    const linkId = readField("linkId");
    await askStore(env, actor, "stopAnsweringSystem", { linkId });
    return `/systems/${linkId}/messages`;
  },
  "pause-system": async ({ env, actor, readField }) => {
    const linkId = readField("linkId");
    await askStore(env, actor, "pauseSystem", { linkId });
    return `/systems/${linkId}`;
  },
  "resume-system": async ({ env, actor, readField }) => {
    const linkId = readField("linkId");
    await askAboutSystems(env, actor, "resumeSystem", { linkId, reason: readField("reason") });
    return `/systems/${linkId}`;
  },
  "save-instructions": async ({ env, actor, readField }) => {
    await askAboutSystems(env, actor, "saveInstructions", { text: readField("text") });
    return "/instructions";
  },
  "clear-instructions": async ({ env, actor }) => {
    await askAboutSystems(env, actor, "clearInstructions", undefined);
    return "/instructions";
  },
  "write-to-system": async ({ env, actor, readField }) => {
    const input = { linkId: readField("linkId"), text: readField("text"), kind: readField("kind") };
    await askAboutSystems(env, actor, "writeToSystem", input);
    return `/systems/${input.linkId}/messages`;
  },
  "end-system": async ({ env, actor, readField }) => {
    const linkId = readField("linkId");
    await askStore(env, actor, "endSystem", { linkId });
    return `/systems/${linkId}`;
  },
  "delete-system": async ({ env, actor, readField }) => {
    await askStore(env, actor, "deleteSystem", { linkId: readField("linkId") });
    return "/systems";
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
