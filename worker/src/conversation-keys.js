import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { openText, sealText } from "./server-keys.js";

/**
 * The part of a KV namespace this needs.
 * @typedef {object} KeyNamespace
 * @property {(names: string[]) => Promise<Map<string, string | null>>} get
 * @property {(name: string, value: string) => Promise<void>} put
 * @property {(name: string) => Promise<void>} delete
 */

const KEYS_PER_READ = 100;

/** KV can take about this long to show a new key, so asking sooner is no use. */
const MISSING_KEY_RETRY_MS = 60_000;

/**
 * One key for each conversation, kept in KV and not in the database. The database can be put back
 * to any moment of its last 30 days, so a key in it would come back with what it opens. Each key
 * is itself encrypted with the server's secret, so a copy of KV opens nothing either.
 *
 * Links to other systems and Instructions have keys of the same sort, under other names, so that an earlier version of
 * the server leaves them alone.
 */
export class ConversationKeys {
  /** @type {Map<string, Buffer>} */
  #keys = new Map();
  /** When to look again for each key that wasn't there. @type {Map<string, number>} */
  #retryTimes = new Map();
  #namespace;
  #serverSecret;
  #kind;

  /**
   * @param {KeyNamespace} namespace
   * @param {string} serverSecret
   * @param {"conversation-key" | "link-key" | "instructions-key"} [kind]
   */
  constructor(namespace, serverSecret, kind = "conversation-key") {
    this.#namespace = namespace;
    this.#serverSecret = serverSecret;
    this.#kind = kind;
  }

  /** @param {string} conversationId */
  #nameKey = (conversationId) => `${this.#kind}:${conversationId}`;

  /** @param {string} conversationId */
  #describeSeal(conversationId) {
    return {
      serverSecret: this.#serverSecret,
      use: this.#kind,
      owner: conversationId,
    };
  }

  /**
   * A key that has been loaded or made, or null.
   * @param {string} conversationId
   */
  find = (conversationId) => this.#keys.get(conversationId) ?? null;

  /**
   * Fetches the keys not here yet. One that is missing, or was made with another secret, stays missing.
   * It is looked for again after a minute, so a lost key doesn't slow down every request.
   * @param {string[]} conversationIds
   * @param {number} now
   */
  async load(conversationIds, now) {
    const missing = conversationIds.filter(
      (id) => !this.#keys.has(id) && now >= (this.#retryTimes.get(id) ?? 0),
    );
    for (let start = 0; start < missing.length; start += KEYS_PER_READ) {
      const ids = missing.slice(start, start + KEYS_PER_READ);
      const found = await this.#namespace.get(ids.map(this.#nameKey));
      for (const id of ids) {
        const sealed = found.get(this.#nameKey(id)) ?? null;
        const key = sealed === null ? null : await openText(sealed, this.#describeSeal(id));
        if (key === null) {
          this.#retryTimes.set(id, now + MISSING_KEY_RETRY_MS);
        } else {
          this.#keys.set(id, Buffer.from(key, "base64url"));
          this.#retryTimes.delete(id);
        }
      }
    }
  }

  /**
   * Makes a key and stores it, before anything is encrypted with it.
   * @param {string} conversationId
   */
  async create(conversationId) {
    const key = randomBytes(32);
    const sealed = await sealText(key.toString("base64url"), this.#describeSeal(conversationId));
    await this.#namespace.put(this.#nameKey(conversationId), sealed);
    this.#keys.set(conversationId, key);
  }

  /** @param {string} conversationId */
  async delete(conversationId) {
    this.#keys.delete(conversationId);
    this.#retryTimes.delete(conversationId);
    await this.#namespace.delete(this.#nameKey(conversationId));
  }
}
