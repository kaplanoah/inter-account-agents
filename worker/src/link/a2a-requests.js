import { z } from "zod";

/**
 * The part of A2A 1.0 (https://a2a-protocol.org) that this server speaks: one method, SendMessage,
 * over JSON-RPC, with one text in each message. A receipt answers at once, and any reply comes later
 * as a message of its own, so there are no tasks to follow.
 * @typedef {z.infer<typeof MESSAGE>} A2AMessage
 * @typedef {string | number | null} RequestId
 * @typedef {{ id: RequestId, message: A2AMessage } | { id: RequestId, refusal: Refusal }} ReadRequest
 */

/**
 * Why a request is refused. The sender's server acts on `reason`, and people read `message`. With
 * `retryAfterMs`, the same message can come again then. Without it, trying again won't help.
 * @typedef {{ type: keyof typeof ERROR_CODES, reason: string, message: string, retryAfterMs?: number }} Refusal
 */

const A2A_VERSION = "1.0";

/** What A2A and JSON-RPC number each kind of error. */
const ERROR_CODES = {
  notJson: -32700,
  badRequest: -32600,
  unknownMethod: -32601,
  badParameters: -32602,
  unsupported: -32004,
  textOnly: -32005,
  extensionNeeded: -32008,
  versionUnsupported: -32009,
};

/** A2A's other methods, which follow tasks or stream. */
const UNSUPPORTED_METHODS = new Set([
  "SendStreamingMessage",
  "GetTask",
  "ListTasks",
  "CancelTask",
  "SubscribeToTask",
  "CreateTaskPushNotificationConfig",
  "GetTaskPushNotificationConfig",
  "ListTaskPushNotificationConfigs",
  "DeleteTaskPushNotificationConfig",
  "GetExtendedAgentCard",
]);

const ID = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
const REQUEST_ID = z.union([z.string().max(64), z.number().int()]);

const MESSAGE = z.strictObject({
  messageId: ID,
  contextId: ID,
  role: z.literal("ROLE_USER"),
  parts: z.tuple([
    z.strictObject({ text: z.string().min(1), mediaType: z.literal("text/plain").optional() }),
  ]),
  metadata: z.record(z.string(), z.unknown()),
  extensions: z.array(z.string()).min(1).max(10),
});

// The official kit always sends a configuration, which only matters for tasks.
const PARAMETERS = z.strictObject({
  message: MESSAGE,
  configuration: z.record(z.string(), z.unknown()).optional(),
});

/** @param {unknown} value */
const isObject = (value) => typeof value === "object" && value !== null && !Array.isArray(value);

/** Far more than any message needs. Without a limit, a stranger could make the server run out of stack. */
const MOST_LEVELS = 20;

/**
 * @param {unknown} value
 * @param {number} levels
 * @returns {boolean}
 */
const isDeeperThan = (value, levels) =>
  typeof value === "object" &&
  value !== null &&
  (levels === 0 || Object.values(value).some((inner) => isDeeperThan(inner, levels - 1)));

/** @param {string | null} header */
const splitHeader = (header) => (header ?? "").split(",").map((part) => part.trim());

/** @param {any} parameters */
const holdsOtherContent = (parameters) =>
  Array.isArray(parameters?.message?.parts) &&
  parameters.message.parts.some(
    (/** @type {any} */ part) => isObject(part) && typeof part.text !== "string",
  );

/**
 * Reads a request to send one message, or says why it's refused. Nothing in it is trusted yet: who
 * sent it is for the signature to say.
 * @param {string} body
 * @param {{ headers: Headers, extension: string }} options The extension every message has to use.
 * @returns {ReadRequest}
 */
export function readSendRequest(body, { headers, extension }) {
  let request;
  try {
    request = JSON.parse(body);
  } catch {
    return refuse(null, "notJson", "NOT_JSON", "The request isn't JSON.");
  }
  const id = REQUEST_ID.safeParse(request?.id).data ?? null;
  if (!isObject(request) || request.jsonrpc !== "2.0" || id === null) {
    return refuse(id, "badRequest", "BAD_REQUEST", "The request isn't JSON-RPC 2.0 with an id.");
  }
  if (headers.get("A2A-Version")?.trim() !== A2A_VERSION) {
    const message = `Send the header A2A-Version: ${A2A_VERSION}.`;
    return refuse(id, "versionUnsupported", "VERSION_NOT_SUPPORTED", message);
  }
  if (UNSUPPORTED_METHODS.has(request.method)) {
    const message = "Only SendMessage works here.";
    return refuse(id, "unsupported", "UNSUPPORTED_OPERATION", message);
  }
  if (request.method !== "SendMessage") {
    return refuse(id, "unknownMethod", "METHOD_NOT_FOUND", "Only SendMessage works here.");
  }
  if (!splitHeader(headers.get("A2A-Extensions")).includes(extension)) {
    const message = `Send the header A2A-Extensions: ${extension}.`;
    return refuse(id, "extensionNeeded", "EXTENSION_SUPPORT_REQUIRED", message);
  }
  if (isDeeperThan(request.params, MOST_LEVELS)) {
    return refuse(id, "badParameters", "INVALID_PARAMS", "The params have too many levels.");
  }
  if (holdsOtherContent(request.params)) {
    const message = "Send text only, without files or data.";
    return refuse(id, "textOnly", "CONTENT_TYPE_NOT_SUPPORTED", message);
  }
  const parameters = PARAMETERS.safeParse(request.params);
  if (!parameters.success || !parameters.data.message.extensions.includes(extension)) {
    // What was wrong is named by its place only, never by repeating what was sent.
    const place = parameters.success ? "message.extensions" : findPlace(parameters.error);
    return refuse(id, "badParameters", "INVALID_PARAMS", `Something is wrong with ${place}.`);
  }
  return { id, message: parameters.data.message };
}

/** @param {z.ZodError} error */
function findPlace(error) {
  const names = error.issues[0].path.filter((step) => typeof step === "string");
  return names.slice(0, 2).join(".") || "params";
}

/**
 * @param {RequestId} id
 * @param {Refusal["type"]} type
 * @param {string} reason
 * @param {string} message
 */
const refuse = (id, type, reason, message) => ({ id, refusal: { type, reason, message } });

/**
 * Says that a message arrived and is saved. A2A answers a message with a message.
 * @param {RequestId} id
 * @param {{ receiptId: string, contextId: string }} receipt
 */
export const writeReceipt = (id, { receiptId, contextId }) => ({
  jsonrpc: "2.0",
  id,
  result: {
    message: {
      messageId: receiptId,
      contextId,
      role: "ROLE_AGENT",
      parts: [{ text: "Received." }],
    },
  },
});

/**
 * @param {RequestId} id
 * @param {Refusal} refusal
 * @param {string} domain Whose reasons these are.
 */
export function writeRefusal(id, { type, reason, message, retryAfterMs }, domain) {
  const data = [{ "@type": "type.googleapis.com/google.rpc.ErrorInfo", reason, domain }];
  if (retryAfterMs === undefined) {
    return { jsonrpc: "2.0", id, error: { code: ERROR_CODES[type], message, data } };
  }
  const retry = {
    "@type": "type.googleapis.com/google.rpc.RetryInfo",
    retryDelay: `${Math.ceil(retryAfterMs / 1000)}s`,
  };
  return {
    jsonrpc: "2.0",
    id,
    error: { code: ERROR_CODES[type], message, data: [...data, retry] },
  };
}
