import { OAuthAuthorizationServer, OAuthResourceServer } from "@cloudflare/workers-oauth-provider";
import { answerBackgroundDoor } from "./background-door.js";
import { answerChatDoor } from "./chat-door.js";

/**
 * The two doors for Claude. Each has its own address and its own tokens, so a background session
 * given one can't use the other.
 */
export const DOORS = {
  chat: { path: "/mcp", answer: answerChatDoor },
  background: { path: "/background/mcp", answer: answerBackgroundDoor },
};

/** @typedef {keyof typeof DOORS} DoorName */

export const SCOPE = "conversations";
const IDLE_SECONDS = 30 * 24 * 60 * 60;

/**
 * @param {string} origin
 * @returns {OAuthAuthorizationServer<any>}
 */
function createAuthorizationServer(origin) {
  return new OAuthAuthorizationServer({
    issuer: origin,
    resources: Object.values(DOORS).map(({ path }) => origin + path),
    scopesSupported: [SCOPE, "offline_access"],
    clientIdMetadataDocumentEnabled: true,
    refreshTokenTTL: IDLE_SECONDS,
    refreshTokenIdleTTL: IDLE_SECONDS,
  });
}

/**
 * @param {import("../env.js").Env} env
 * @param {string} origin
 */
export const openOAuth = (env, origin) => createAuthorizationServer(origin).getOAuthApi(env);

/**
 * Sign-in discovery, tokens and revocation.
 * @param {Request} request
 * @param {import("../env.js").Env} env
 * @param {any} executionContext
 */
export function answerOAuth(request, env, executionContext) {
  const { origin } = new URL(request.url);
  return createAuthorizationServer(origin).fetch(request, env, executionContext);
}

/**
 * @param {DoorName} name
 * @param {Request} request
 * @param {import("../env.js").Env} env
 * @param {any} executionContext
 */
export function answerDoor(name, request, env, executionContext) {
  const { origin } = new URL(request.url);
  const { path, answer } = DOORS[name];
  const authorizationServer = createAuthorizationServer(origin);
  const door = new OAuthResourceServer({
    resourceMetadata: { resource: origin + path, authorization_servers: [origin] },
    requiredScopes: [SCOPE],
    validateToken: () => (/** @type {string} */ resource, /** @type {string} */ token) =>
      authorizationServer.validateToken(resource, token, /** @type {any} */ (env)),
    handler: {
      fetch: (/** @type {Request} */ authorized, _env, /** @type {any} */ { props, auth }) =>
        answer(authorized, env, { personId: props.personId, clientId: auth.clientId ?? "" }),
    },
  });
  return door.fetch(request, /** @type {any} */ (env), executionContext);
}

/**
 * Which door an authorization is for.
 * @param {string | undefined} resource
 * @returns {DoorName | null}
 */
export function findDoorName(resource) {
  if (resource === undefined) return null;
  const { pathname } = new URL(resource);
  if (pathname === DOORS.chat.path) return "chat";
  return pathname === DOORS.background.path ? "background" : null;
}

/**
 * Signs every Claude of one person's out.
 * @param {import("../env.js").Env} env
 * @param {string} origin
 * @param {string} personId
 */
export async function revokeEveryGrant(env, origin, personId) {
  const oauth = openOAuth(env, origin);
  for (;;) {
    // Always from the start: each pass deletes what the last one listed.
    const { items } = await oauth.listUserGrants(personId, { limit: 100 });
    if (items.length === 0) return;
    for (const { id } of items) await oauth.revokeGrant(id, personId);
  }
}
