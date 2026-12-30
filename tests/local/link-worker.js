// The real store and address for linked systems, with a way to link one without the website.
import { ConversationKeys } from "../../worker/src/conversation-keys.js";
import { answerLink } from "../../worker/src/link/link-door.js";
import { addLink, confirmLink, deleteLink, findOpenLink } from "../../worker/src/link/links.js";
import { openOwnKey } from "../../worker/src/link/own-system.js";
import { writeLinkMessage } from "../../worker/src/link/write-link-message.js";
import { ServerStore } from "../../worker/src/store.js";

export class LinkStore extends ServerStore {
  #open() {
    return { sql: this.ctx.storage.sql, now: Date.now(), findKey: () => null };
  }

  /** @param {{ id: string, confirmation: any, ownKey: any }} link */
  async linkSystem({ id, confirmation, ownKey }) {
    await new ConversationKeys(this.env.OAUTH_KV, this.env.SERVER_SECRET, "link-key").create(id);
    const context = this.#open();
    const [{ id: ownerId }] = context.sql.exec("SELECT id FROM people").toArray();
    await this.acceptPrivacy(ownerId);
    addLink(context, { id, ownerId, name: "Sam's system" });
    confirmLink(context, id, confirmation, ownKey);
    return findOpenLink(context, id)?.threadId;
  }

  /**
   * Nothing on the server writes to a link yet, so this does.
   * @param {import("../../worker/src/link/write-link-message.js").Draft} draft
   */
  async writeMessage(draft) {
    const keys = new ConversationKeys(this.env.OAUTH_KV, this.env.SERVER_SECRET, "link-key");
    const { storage } = this.ctx;
    const open = () => ({
      sql: storage.sql,
      now: Date.now(),
      findKey: keys.find,
      transact: (/** @type {() => any} */ run) => storage.transactionSync(run),
    });
    const signingKey = await openOwnKey(this.env.SERVER_SECRET);
    const answer = await writeLinkMessage(open, { keys, signingKey }, draft);
    await storage.setAlarm(Date.now());
    return answer;
  }

  /** @param {string} id */
  async unlinkSystem(id) {
    deleteLink(this.#open(), id);
    await this.alarm();
  }

  async readTables() {
    const read = (/** @type {string} */ table) =>
      this.ctx.storage.sql.exec(`SELECT * FROM ${table}`).toArray();
    return {
      messages: read("link_messages"),
      marks: read("link_marks"),
      sendings: read("link_sendings"),
      log: read("link_log"),
    };
  }
}

export default {
  /**
   * @param {Request} request
   * @param {any} env
   */
  async fetch(request, env) {
    if (new URL(request.url).pathname === "/a2a") return answerLink(request, env);
    const { method, input } = /** @type {any} */ (await request.json());
    return Response.json((await env.STORE.getByName("main")[method](input)) ?? null);
  },
};
