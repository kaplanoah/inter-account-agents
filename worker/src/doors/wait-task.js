import { TasksExtension } from "@modelcontextprotocol/server/ext/tasks";
import { RuleError } from "../core/rule-error.js";
import { askStore } from "../env.js";
import { answerTool, writeTime } from "./tool-answers.js";

const CHECK_EVERY_MS = 30_000;

/**
 * What a waiting chat is told in the end. The words are fixed, so nothing of a conversation gets into
 * a chat before it has shown again that its tools are locked.
 */
const ENDINGS = {
  news: "There is something new in this conversation. Call open_turn with the same turn_code as before, and do the check it asks for again.",
  over: "This wait is over, and there is nothing to do. Don't call any tool. Reply with only this line: This chat is closed. If the conversation goes on, a new chat starts.",
};

/** @typedef {import("@modelcontextprotocol/server/ext/tasks").TaskStore} TaskStore */

/**
 * Shows a waiting chat to its app as an MCP task, which the app checks by itself until it ends. The
 * waits are kept in the server's store, each for one person.
 * @param {import("../env.js").Env} env
 * @param {import("../core/log.js").Actor} actor
 */
export function createWaitTasks(env, actor) {
  /** @type {TaskStore} */
  const store = {
    create: async ({ context }) => describeTask(String(context?.id), "working"),
    get: async (id) => {
      const state = await askStore(env, actor, "checkWait", { id }).catch(giveNothingIfRefused);
      if (state === undefined) return undefined;
      if (state === "waiting") return describeTask(id, "working");
      return { ...describeTask(id, "completed"), result: answerTool({ next: ENDINGS[state] }) };
    },
    // A wait never asks its app for anything, so there is nothing to answer.
    update: async () => false,
    cancel: async (id) => {
      await askStore(env, actor, "cancelWait", { id });
      return true;
    },
  };
  const extension = new TasksExtension(store, { principal: () => actor.personId });
  return {
    extension,
    /**
     * The answer that keeps a chat waiting, in place of a tool's usual one.
     * @param {import("@modelcontextprotocol/server").ServerContext} context
     * @param {string} id
     */
    keepWaiting: (context, id) => extension.create(context, { context: { id } }),
  };
}

/**
 * It has no end date of its own, because the server answers about any wait, also one that is over.
 * @template {"working" | "completed"} Status
 * @param {string} taskId
 * @param {Status} status
 */
function describeTask(taskId, status) {
  const now = writeTime(Date.now());
  return {
    taskId,
    status,
    createdAt: now,
    lastUpdatedAt: now,
    ttlMs: null,
    pollIntervalMs: CHECK_EVERY_MS,
  };
}

/** @param {unknown} error */
function giveNothingIfRefused(error) {
  if (error instanceof RuleError) return undefined;
  throw error;
}
