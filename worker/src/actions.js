import { randomBytes } from "node:crypto";
import { RuleError } from "./core/rule-error.js";
import { isFireUrl } from "./delivery.js";
import { revokeEveryGrant } from "./doors/oauth.js";
import { askStore, openStore } from "./env.js";
import { findGitHubSignInId } from "./github-sign-in.js";
import { sealText } from "./server-keys.js";
import { readReturnPath } from "./sign-in.js";

const MAX_KEY_LENGTH = 500;

/**
 * What a button on the website does, and where the browser goes next.
 * @typedef {object} ActionRequest
 * @property {import("./env.js").Env} env
 * @property {string} origin
 * @property {import("./core/log.js").Actor} actor
 * @property {(name: string) => string} readField
 * @property {typeof fetch} fetcher
 */

/** @type {Record<string, (request: ActionRequest) => Promise<string>>} */
const ACTIONS = {
  pause: async ({ env, actor }) => {
    await askStore(env, actor, "pause");
    return "/";
  },
  unpause: async ({ env, actor }) => {
    await askStore(env, actor, "unpause");
    return "/";
  },
  "approve-brief": async ({ env, actor, readField }) => {
    const brief = await askStore(env, actor, "approveBrief", { briefId: readField("briefId") });
    return `/conversations/${brief.conversationId}`;
  },
  "decline-brief": async ({ env, actor, readField }) => {
    await askStore(env, actor, "declineBrief", { briefId: readField("briefId") });
    return "/";
  },
  "send-message": async ({ env, actor, readField }) => {
    const conversationId = readField("conversationId");
    await askStore(env, actor, "sendMessage", { conversationId, text: readField("text") });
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
    return "/";
  },
  "save-wake-settings": async ({ env, actor, readField }) => {
    const fireUrl = readField("fireUrl").trim();
    const key = readField("key").trim();
    if (!isFireUrl(fireUrl)) {
      throw new RuleError(
        "bad_fire_url",
        "That isn't a Claude task's Fire URL. It starts with https://api.anthropic.com/v1/claude_code/routines/ and ends with /fire.",
      );
    }
    if (!/^[\x21-\x7e]+$/.test(key) || key.length > MAX_KEY_LENGTH) {
      throw new RuleError("bad_key", "That isn't a task's token. Copy it again from Claude.");
    }
    const sealedKey = await sealText(key, {
      serverSecret: env.SERVER_SECRET,
      use: "wake-key",
      owner: actor.personId,
    });
    await askStore(env, actor, "saveWakeSettings", { fireUrl, sealedKey });
    return "/settings";
  },
  "forget-wake-settings": async ({ env, actor }) => {
    await askStore(env, actor, "forgetWakeSettings");
    return "/settings";
  },
  "start-alerts": async ({ env, actor }) => {
    // Anyone who knows an ntfy topic can read it, so the server makes one nobody can guess.
    const channel = `inter-account-agents-${randomBytes(16).toString("hex")}`;
    await askStore(env, actor, "saveAlertChannel", { channel });
    return "/settings";
  },
  "stop-alerts": async ({ env, actor }) => {
    await askStore(env, actor, "saveAlertChannel", { channel: null });
    return "/settings";
  },
  disconnect: async ({ env, origin, actor }) => {
    await revokeEveryGrant(env, origin, actor.personId);
    return "/settings";
  },
  "pause-server": async ({ env, actor }) => {
    await askStore(env, actor, "setServerPaused", { isPaused: true });
    return "/people";
  },
  "unpause-server": async ({ env, actor }) => {
    await askStore(env, actor, "setServerPaused", { isPaused: false });
    return "/people";
  },
  "invite-person": async ({ env, actor, readField, fetcher }) => {
    // Checked before asking GitHub, so only the host can make the server look anyone up.
    await askStore(env, actor, "listEveryone");
    const username = readField("username").trim().replace(/^@/, "");
    const signInId = await findGitHubSignInId(env, username, fetcher);
    await askStore(env, actor, "invitePerson", { signInId, name: readField("name") });
    return "/people";
  },
  "remove-person": async ({ env, origin, actor, readField }) => {
    const personId = readField("personId");
    // Removal takes effect here; revoking their tokens after it is tidying up.
    await askStore(env, actor, "removePerson", { personId });
    await revokeEveryGrant(env, origin, personId);
    return "/people";
  },
};

/**
 * Does what a signed-in person's button asks, and gives the path to show next. Null means there is
 * no such button.
 * @param {string} name
 * @param {FormData} form
 * @param {{ env: import("./env.js").Env, origin: string, person: import("./core/people.js").Person, fetcher: typeof fetch }} request
 */
export async function runAction(name, form, { env, origin, person, fetcher }) {
  const readField = (/** @type {string} */ field) => {
    const value = form.get(field);
    if (typeof value !== "string") throw new RuleError("missing_field", `The ${field} is missing.`);
    return value;
  };
  if (name === "accept-privacy") {
    await openStore(env).acceptPrivacy(person.id);
    return readReturnPath(readField("returnTo"), origin);
  }
  if (!Object.hasOwn(ACTIONS, name)) return null;
  const actor = { personId: person.id, via: /** @type {const} */ ("page") };
  return ACTIONS[name]({ env, origin, actor, readField, fetcher });
}
