import { RuleError } from "./core/rule-error.js";

/**
 * What the Worker is given: its storage, and the secrets `worker/wrangler.toml` names.
 * @typedef {object} Env
 * @property {{ getByName: (name: string) => Store }} STORE
 * @property {import("./conversation-keys.js").KeyNamespace} OAUTH_KV Sign-ins, and the keys of conversations and links.
 * @property {{ tag: string }} VERSION The live release, tagged with its commit.
 * @property {string} HOST_GITHUB_ID The numeric GitHub id of the person who runs the server.
 * @property {string} HOST_NAME What that person is called here.
 * @property {string} GITHUB_CLIENT_ID
 * @property {string} GITHUB_CLIENT_SECRET
 * @property {string} SERVER_SECRET Random. Every other key the server uses is derived from it.
 */

/**
 * @typedef {import("./core/log.js").Actor} Actor
 * @typedef {import("./core/people.js").Person} Person
 * @typedef {import("./link/link-steps.js").HostSteps} HostSteps
 * @typedef {import("./link/link-steps.js").OtherOwnerSteps} OtherOwnerSteps
 * @typedef {import("./link/link-turn-steps.js").TurnSteps} TurnSteps
 * @typedef {{ isAllowed: true, value: any } | { isAllowed: false, code: string, message: string, next: string }} StoreAnswer
 */

/**
 * What the Worker asks of its store, `ServerStore`.
 * @typedef {object} Store
 * @property {(actor: Actor, name: import("./operations.js").OperationName, input: any) => Promise<import("./operations.js").OperationAnswer<any>>} runOperation
 * @property {(actor: Actor, code: string) => Promise<WaitAnswer>} waitForMessages
 * @property {(signInId: string) => Promise<Person | null>} findPersonBySignIn
 * @property {(personId: string) => Promise<void>} acceptPrivacy
 * @property {(personId: string, username: string) => Promise<string>} startWebSession
 * @property {(token: string) => Promise<Person | null>} findWebSession
 * @property {(token: string) => Promise<void>} endWebSession
 * @property {(token: string) => Promise<import("./core/join-requests.js").JoinLinkState>} readJoinLink
 * @property {(input: { token: string | null, signInId: string, username: string }) => Promise<import("./core/join-requests.js").JoinAnswer>} askToJoin
 * @property {(statusToken: string) => Promise<ReturnType<typeof import("./core/join-requests.js").readJoinStatus>>} readJoinStatus
 * @property {() => Promise<string>} readHostName
 * @property {() => Promise<number>} readLifeDays
 * @property {(actor: Actor, name: keyof HostSteps, input: any) => Promise<StoreAnswer>} runLinkStep
 * @property {(name: keyof OtherOwnerSteps, input: any) => Promise<StoreAnswer>} runOtherOwnerStep
 * @property {(actor: Actor, code: string) => Promise<boolean>} isLinkCode
 * @property {(actor: Actor, name: keyof TurnSteps, input: any) => Promise<StoreAnswer>} runLinkTurnStep
 * @property {(actor: Actor, code: string) => Promise<StoreAnswer>} waitForLinkNews
 * @property {(message: import("./link/a2a-requests.js").A2AMessage) => Promise<import("./link/link-upkeep.js").LinkAnswer>} receiveLinkMessage
 */

/**
 * What a waiting session hears: something new, or that nothing came.
 * @typedef {ReturnType<typeof import("./core/turns.js").readNewMessages> | { messages: [], canWaitAgain: boolean }} News
 * @typedef {{ isAllowed: true, value: News } | { isAllowed: false, code: string, message: string, next: string }} WaitAnswer
 */

/** @param {Env} env */
export const openStore = (env) => env.STORE.getByName("main");

/**
 * Runs an operation in the store, throwing its refusal as the `RuleError` it was there.
 * @template {import("./operations.js").OperationName} Name
 * @param {Env} env
 * @param {Actor} actor
 * @param {Name} name
 * @param {import("./operations.js").OperationInput<Name>} input
 * @returns {Promise<ReturnType<import("./operations.js").Operations[Name]["run"]>>}
 */
export async function askStore(env, actor, name, ...input) {
  return readAnswer(await openStore(env).runOperation(actor, name, input[0]));
}

/**
 * Asks the store something about linked systems for the host: see `link-steps.js`.
 * @template {keyof HostSteps} Name
 * @param {Env} env
 * @param {Actor} actor
 * @param {Name} name
 * @param {Parameters<HostSteps[Name]>[3]} input
 * @returns {Promise<Awaited<ReturnType<HostSteps[Name]>>>}
 */
export async function askAboutSystems(env, actor, name, input) {
  return readAnswer(await openStore(env).runLinkStep(actor, name, input));
}

/**
 * Asks the store something for a background Claude's turn on a link: see `link-turn-steps.js`.
 * @template {keyof TurnSteps} Name
 * @param {Env} env
 * @param {Actor} actor
 * @param {Name} name
 * @param {Parameters<TurnSteps[Name]>[3]} input
 * @returns {Promise<Awaited<ReturnType<TurnSteps[Name]>>>}
 */
export async function askLinkTurn(env, actor, name, input) {
  return readAnswer(await openStore(env).runLinkTurnStep(actor, name, input));
}

/**
 * Asks the store something for the owner of another system, who has no account here.
 * @template {keyof OtherOwnerSteps} Name
 * @param {Env} env
 * @param {Name} name
 * @param {Parameters<OtherOwnerSteps[Name]>[1]} input
 * @returns {Promise<ReturnType<OtherOwnerSteps[Name]>>}
 */
export async function askForOtherOwner(env, name, input) {
  return readAnswer(await openStore(env).runOtherOwnerStep(name, input));
}

/**
 * @template Value
 * @param {{ isAllowed: true, value: Value } | { isAllowed: false, code: string, message: string, next: string }} answer
 */
export function readAnswer(answer) {
  if (!answer.isAllowed) throw new RuleError(answer.code, answer.message, answer.next);
  return answer.value;
}
