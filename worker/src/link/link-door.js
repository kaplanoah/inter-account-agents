import { openStore } from "../env.js";
import { readBody } from "../request-body.js";
import { answerJson, answerText, isReading } from "../responses.js";
import { readSendRequest, writeReceipt, writeRefusal } from "./a2a-requests.js";
import { writeCard } from "./link-card.js";
import { LINK_EXTENSION } from "./link-messages.js";
import { readOwnSystem } from "./own-system.js";

const MAX_BYTES = 64 * 1024;

/** Whose reasons a refusal gives: A2A's own, or the ones of our extension. */
const A2A_DOMAIN = "a2a-protocol.org";
const LINK_DOMAIN = "agent-link";

/** What each reason means, for whoever runs the other system. @type {Record<string, string>} */
const MESSAGES = {
  NOT_ACCEPTED: "This isn't a message from a system that is linked here.",
  EXPIRED: "The message is more than a day old. Write a new one.",
  DATED_AHEAD: "The message is dated more than 5 minutes ahead. Check your system's clock.",
  ID_REUSED: "Another message already has this id. Give each message its own.",
  TERMS_CHANGED: "Both owners confirmed another version of the terms. Send that version's number.",
  WRONG_THREAD: "The contextId isn't the one of this connection.",
  PAUSED: "Messages are paused here. Send the same message again later.",
  LIMIT_REACHED: "That's the most messages this connection may send for now. Send it again later.",
  TEXT_REFUSED:
    "The text or a name is too long, or holds hidden characters or what looks like a key. Take that out, and send it as a new message.",
  UNAVAILABLE: "The server can't save the message right now. Send the same one again later.",
};

/**
 * Answers a linked system that sends a message, over A2A. Anyone can call this, and only a signature
 * from a key that both owners confirmed gets further than being read.
 * @param {Request} request
 * @param {import("../env.js").Env} env
 */
export async function answerLink(request, env) {
  if (request.method !== "POST") {
    return answerText("Send a message here with POST.", 405, { Allow: "POST" });
  }
  const body = await readBody(request, MAX_BYTES);
  if (body === null) return answerText("Send at most 64 KB.", 413);
  const read = readSendRequest(body, { headers: request.headers, extension: LINK_EXTENSION });
  if ("refusal" in read) return answerJson(writeRefusal(read.id, read.refusal, A2A_DOMAIN));
  const { id, message } = read;
  const answer = await openStore(env).receiveLinkMessage(message);
  if (answer.isAccepted) {
    const { receiptId } = answer;
    return answerJson(writeReceipt(id, { receiptId, contextId: message.contextId }));
  }
  const { reason, retryAfterMs } = answer;
  const refusal = {
    type: /** @type {const} */ ("badRequest"),
    reason,
    message: MESSAGES[reason],
    ...(retryAfterMs !== undefined && { retryAfterMs }),
  };
  return answerJson(writeRefusal(id, refusal, LINK_DOMAIN));
}

/**
 * Answers whoever asks what the server is to other systems, in A2A's own form. It is the same whether
 * any system is linked or not.
 * @param {Request} request
 * @param {import("../env.js").Env} env
 */
export async function answerCard(request, env) {
  if (!isReading(request)) {
    return answerText("Read this address with GET.", 405, { Allow: "GET, HEAD" });
  }
  return answerJson(writeCard(await readOwnSystem(new URL(request.url).origin, env)));
}
