import { createHash } from "node:crypto";
import { z } from "zod";
import { writeCanonicalJson } from "./canonical-json.js";
import { isSignedJson, signJson } from "./signed-json.js";

/**
 * The messages that this server and another system exchange over a link: an A2A message, with what
 * A2A has no place for in its metadata, under the name of our extension.
 *
 * The format's version is part of that name. A change that breaks the format needs a new name, so
 * neither side can misread a message.
 * @typedef {import("./a2a-requests.js").A2AMessage} A2AMessage
 * @typedef {import("./signed-json.js").PublicKey} PublicKey
 * @typedef {import("./signed-json.js").SigningKey} SigningKey
 * @typedef {z.infer<typeof DETAILS>} Details
 * @typedef {Omit<Details, "signature">} UnsignedDetails
 * @typedef {{ messageId: string, contextId: string, text: string, details: UnsignedDetails }} LinkMessage
 * @typedef {{ connectionId: string, sender: string, receiver: string, publicKey: PublicKey }} Link
 *   What both owners confirmed. `sender` and `receiver` are what each system is called.
 */

export const LINK_EXTENSION = "https://github.com/kaplanoah/inter-account-agents/agent-link/v1";

/** Also names the version, so a signature never passes for another kind of document or version. */
const MESSAGE_KIND = "agent-link.message.v1";

const MINUTE_MS = 60_000;

/** Both sides have to use the same numbers, so they are part of the format and not a setting. */
export const MESSAGE_LIFE_MS = 24 * 60 * MINUTE_MS;
export const MAX_CLOCK_LEAD_MS = 5 * MINUTE_MS;

/** @param {number} time */
const writeTime = (time) => `${new Date(time).toISOString().slice(0, 19)}Z`;

const ID = z.string().regex(/^[A-Za-z0-9_-]{16,64}$/);
const NAME = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/);
// Written back, a time has to be the same, because Date.parse reads February 30 as March 2.
const TIME = z.string().refine((text) => {
  const time = Date.parse(text);
  return !Number.isNaN(time) && writeTime(time) === text;
});
const COUNT = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER);

// The id decides who someone is. A name can change or repeat, so it's only for showing.
const PERSON = z.strictObject({
  type: z.literal("person"),
  github_id: COUNT,
  name: z.string().min(1).max(40),
});
const AGENT = z.strictObject({ type: z.literal("agent"), id: NAME });

const DETAILS = z.strictObject({
  connection_id: ID,
  terms_version: COUNT,
  // Each side counts its own messages. It's only for sorting: messages may come in any order.
  sequence: COUNT,
  sent_at: TIME,
  from: z.strictObject({
    orchestration: NAME,
    author: z.discriminatedUnion("type", [PERSON, AGENT]),
    // The person who asked an agent to write it.
    on_behalf_of: PERSON.optional(),
  }),
  to: NAME,
  kind: z.enum(["say", "ask"]),
  in_reply_to: ID.optional(),
  derived_from: z.array(ID).min(1).max(20).optional(),
  signature: z.strictObject({
    protected: z.string().max(500),
    signature: z.string().max(100),
  }),
});

/**
 * A message ready to send. It's stored as it is, and sent again as it is, so that the other side can
 * tell a second try from a second message.
 * @param {{ messageId: string, contextId: string, text: string, sentAt: number, details: Omit<UnsignedDetails, "sent_at"> }} message
 * @param {SigningKey} signingKey
 * @returns {Promise<A2AMessage>}
 */
export async function makeLinkMessage({ messageId, contextId, text, sentAt, details }, signingKey) {
  const unsigned = { ...details, sent_at: writeTime(sentAt) };
  const signature = await signJson(putTogether({ messageId, contextId, text, details: unsigned }), {
    kind: MESSAGE_KIND,
    signingKey,
  });
  // Checked by the rules for what comes in, so a mistake here shows before anything is sent.
  return putTogether({
    messageId,
    contextId,
    text,
    details: DETAILS.parse({ ...unsigned, signature }),
  });
}

/**
 * @param {{ messageId: string, contextId: string, text: string, details: UnsignedDetails | Details }} parts
 * @returns {A2AMessage}
 */
const putTogether = ({ messageId, contextId, text, details }) => ({
  messageId,
  contextId,
  role: "ROLE_USER",
  parts: [{ text }],
  metadata: { [LINK_EXTENSION]: details },
  extensions: [LINK_EXTENSION],
});

/**
 * Which connection a message says it belongs to, to look up its key. Nothing is known to be true yet.
 * @param {A2AMessage} message
 * @returns {string | null}
 */
export function readConnectionId(message) {
  const details = DETAILS.safeParse(message.metadata[LINK_EXTENSION]);
  return details.data?.connection_id ?? null;
}

/**
 * The message, once it's certain that the linked system signed all of it for this server and that it
 * is still valid. `hash` tells the same message sent again from another one with its id.
 *
 * Every failed check of who sent it gives NOT_ACCEPTED, so nobody can find out which connections exist.
 * @param {A2AMessage} message
 * @param {{ link: Link | null, now: number }} options No link when the connection is unknown.
 * @returns {Promise<{ isAccepted: true, message: LinkMessage, hash: string } | { isAccepted: false, reason: "NOT_ACCEPTED" | "EXPIRED" | "DATED_AHEAD" }>}
 */
export async function openLinkMessage(message, { link, now }) {
  const checked = DETAILS.safeParse(message.metadata[LINK_EXTENSION]);
  if (link === null || !checked.success) return refuse("NOT_ACCEPTED");
  const { signature, ...details } = checked.data;
  // Only what's in here is signed, so anything else in the message is refused, not ignored.
  const signed = putTogether({
    messageId: message.messageId,
    contextId: message.contextId,
    text: message.parts[0].text,
    details,
  });
  const isExpected =
    details.connection_id === link.connectionId &&
    details.from.orchestration === link.sender &&
    details.to === link.receiver &&
    hasSameJson(removeSignature(message), signed) &&
    (await isSignedJson(signed, signature, { kind: MESSAGE_KIND, publicKey: link.publicKey }));
  if (!isExpected) return refuse("NOT_ACCEPTED");
  const age = now - Date.parse(details.sent_at);
  if (age > MESSAGE_LIFE_MS) return refuse("EXPIRED");
  if (age < -MAX_CLOCK_LEAD_MS) return refuse("DATED_AHEAD");
  const { messageId, contextId } = message;
  return {
    isAccepted: true,
    message: { messageId, contextId, text: message.parts[0].text, details },
    hash: createHash("sha256").update(writeCanonicalJson(signed)).digest("base64url"),
  };
}

/**
 * False for what can't be written as canonical JSON, such as half a character. Nobody can have signed
 * that, and an error here would show a stranger that the connection exists.
 * @param {unknown} received
 * @param {unknown} signed
 */
function hasSameJson(received, signed) {
  try {
    return writeCanonicalJson(received) === writeCanonicalJson(signed);
  } catch {
    return false;
  }
}

/** @param {A2AMessage} message */
function removeSignature(message) {
  const details = { .../** @type {Details} */ (message.metadata[LINK_EXTENSION]) };
  Reflect.deleteProperty(details, "signature");
  return { ...message, metadata: { ...message.metadata, [LINK_EXTENSION]: details } };
}

/**
 * @template {string} Reason
 * @param {Reason} reason
 */
const refuse = (reason) => ({ isAccepted: /** @type {const} */ (false), reason });
