import { readFileSync } from "node:fs";
import "./workers-module.js";
import { SESSION_COOKIE } from "../worker/src/cookies.js";
import {
  acceptPrivacy,
  findPersonBySignIn,
  readHostName,
  saveUsername,
} from "../worker/src/core/people.js";
import { askToJoin, readJoinLink, readJoinStatus } from "../worker/src/core/join-requests.js";
import { endWebSession, findWebSession, startWebSession } from "../worker/src/core/web-sessions.js";
import { ConversationKeys } from "../worker/src/conversation-keys.js";
import { runHostStep, runOtherOwnerStep } from "../worker/src/link/link-steps.js";
import { isLinkCode, runTurnStep } from "../worker/src/link/link-turn-steps.js";
import { openOwnKey } from "../worker/src/link/own-system.js";
import { receiveLinkMessage } from "../worker/src/link/link-upkeep.js";
import { runOperation } from "../worker/src/operations.js";
import { createFakeKeyNamespace } from "./fake-key-namespace.js";
import { readLifeDays } from "../worker/src/core/retention.js";
import { PUBLIC_FILE_SOURCES } from "./public-files.js";
import { createTestServer } from "./test-server.js";

export const { answerRequest } = await import("../worker/src/answer.js");

const ORIGIN = "https://inter-account-agents.example.com";

/** The real files, which the bundle carries too. */
export const PUBLIC_FILES = new Map(
  Object.entries(PUBLIC_FILE_SOURCES).map(([path, source]) => [
    path,
    new Uint8Array(readFileSync(source)),
  ]),
);

/** @typedef {{ personId: string, token: string }} Browser */

/**
 * The website in front of a test server's core, with signed-in browsers to visit it.
 * @param {typeof fetch} [fetcher] Plays the services outside. Unless given, nothing answers.
 */
export function createTestWebsite(fetcher = () => Promise.reject(new Error("No network here."))) {
  const server = createTestServer();
  const { context } = server;
  const namespace = createFakeKeyNamespace();
  const linkKeys = new ConversationKeys(namespace, "x".repeat(32), "link-key");
  const openLinks = () => ({ ...context, findKey: linkKeys.find });
  const instructionKeys = new ConversationKeys(namespace, "x".repeat(32), "instructions-key");
  const openKey = () => openOwnKey("x".repeat(32));
  const outside = { namespace, keys: linkKeys, instructionKeys, openOwnKey: openKey };
  /** @type {import("../worker/src/env.js").Store} */
  const store = {
    runOperation: async (actor, name, input) =>
      /** @type {Function} */ (runOperation)(context, actor, name, input),
    waitForMessages: async () => ({
      isAllowed: true,
      value: { messages: [], canWaitAgain: false },
    }),
    findPersonBySignIn: async (signInId) => findPersonBySignIn(context, signInId),
    acceptPrivacy: async (personId) => acceptPrivacy(context, { personId, via: "page" }),
    startWebSession: async (personId, username) => {
      saveUsername(context, personId, username);
      return startWebSession(context, personId);
    },
    findWebSession: async (token) => findWebSession(context, token),
    endWebSession: async (token) => endWebSession(context, token),
    readJoinLink: async (token) => readJoinLink(context, token),
    askToJoin: async (input) => askToJoin(context, input),
    readJoinStatus: async (statusToken) => readJoinStatus(context, statusToken),
    readHostName: async () => readHostName(context),
    readLifeDays: async () => readLifeDays(context),
    runLinkStep: (actor, name, input) => runHostStep(openLinks, outside, actor, name, input),
    runOtherOwnerStep: (name, input) => runOtherOwnerStep(openLinks, name, input),
    isLinkCode: async (actor, code) => isLinkCode(openLinks(), actor, code),
    runLinkTurnStep: (actor, name, input) => runTurnStep(openLinks, outside, actor, name, input),
    waitForLinkNews: (actor, code) =>
      runTurnStep(openLinks, outside, actor, "readLinkNews", { code, isLast: true }),
    receiveLinkMessage: (message) => receiveLinkMessage(openLinks, outside, message),
  };
  /** @type {import("../worker/src/env.js").Env} */
  const env = {
    STORE: { getByName: () => store },
    OAUTH_KV: namespace,
    VERSION: { tag: "example-release" },
    HOST_GITHUB_ID: "1",
    HOST_NAME: "Ada",
    GITHUB_CLIENT_ID: "client",
    GITHUB_CLIENT_SECRET: "x".repeat(20),
    SERVER_SECRET: "x".repeat(32),
  };

  /**
   * @param {Browser | null} browser
   * @param {string} path
   * @param {RequestInit & { headers?: Record<string, string> }} [options]
   */
  const visit = (browser, path, { headers = {}, ...options } = {}) =>
    answerRequest(
      new Request(ORIGIN + path, {
        ...options,
        headers: {
          ...headers,
          ...(browser && { Cookie: `other=1; ${SESSION_COOKIE}=${browser.token}` }),
        },
      }),
      env,
      { now: context.now, fetcher, executionContext: {}, publicFiles: PUBLIC_FILES },
    );

  /** @param {string} personId @returns {Browser} */
  const signIn = (personId) => ({ personId, token: startWebSession(context, personId) });

  return {
    server,
    env,
    linkKeys,
    instructionKeys,
    visit,
    ada: signIn(server.ada),
    /** @param {string} name @param {string} signInId */
    join: (name, signInId) => signIn(server.invite(name, signInId)),
    /** @param {string} name @param {string} signInId */
    inviteOnly: (name, signInId) => {
      server.run(server.ada, "page", "invitePerson", { name, signInId, username: name });
      return signIn(findPersonBySignIn(context, signInId)?.id ?? "");
    },
    /** @param {Browser | null} browser @param {string} path */
    browse: (browser, path) => visit(browser, path),
    /**
     * @param {Browser} browser
     * @param {string} path
     * @param {Record<string, string>} fields
     * @param {{ origin?: string | null }} [options]
     */
    submit: (browser, path, fields, { origin = ORIGIN } = {}) =>
      visit(browser, path, {
        method: "POST",
        body: new URLSearchParams(fields),
        headers: origin === null ? {} : { Origin: origin },
      }),
  };
}
