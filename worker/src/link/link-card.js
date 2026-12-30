import { createHash } from "node:crypto";
import { z } from "zod";
import { RuleError } from "../core/rule-error.js";
import { readBody } from "../request-body.js";
import { isLinkAddress } from "./link-addresses.js";
import { LINK_EXTENSION } from "./link-messages.js";
import { readPublicKey } from "./signed-json.js";

/**
 * A2A's description of a system, its Agent Card, which also says what its messages are signed with.
 * Whoever controls the address controls the card, so nobody trusts it: both owners compare the keys.
 * @typedef {{ name: string, address: string, publicKey: import("./signed-json.js").PublicKey }} SystemFacts
 */

/** Where A2A puts a card, on the host of the system's address. */
export const CARD_PATH = "/.well-known/agent-card.json";

const REQUEST_TIMEOUT_MS = 10_000;
const MAX_CARD_BYTES = 64 * 1024;
const FINGERPRINT_BYTES = 16;

// Everything else in a card is left alone, and never shown or kept.
const CARD = z.object({
  supportedInterfaces: z.array(
    z.object({ url: z.string(), protocolBinding: z.string(), protocolVersion: z.string() }),
  ),
  capabilities: z.object({
    extensions: z.array(z.object({ uri: z.string(), params: z.unknown().optional() })),
  }),
});
const PARAMS = z.object({
  name: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/),
  public_key: z.unknown(),
});

/**
 * What the server is called on its links, from its host's name.
 * @param {string} hostName
 */
export const nameSystem = (hostName) =>
  hostName
    .normalize("NFKD")
    .replace(/[^A-Za-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40)
    .toLowerCase() || "server";

/**
 * The server's own card.
 * @param {SystemFacts} own
 */
export const writeCard = ({ name, address, publicKey }) => ({
  name,
  description: "Takes messages from systems that both owners have linked.",
  supportedInterfaces: [{ url: address, protocolBinding: "JSONRPC", protocolVersion: "1.0" }],
  version: "1",
  capabilities: {
    extensions: [
      {
        uri: LINK_EXTENSION,
        description:
          "Signed messages between two systems whose owners confirmed each other's keys.",
        required: true,
        params: { name, public_key: publicKey },
      },
    ],
  },
  defaultInputModes: ["text/plain"],
  defaultOutputModes: ["text/plain"],
  skills: [
    {
      id: "messages",
      name: "Messages",
      description: "Passes a message to the owner's agent, which answers with one of its own.",
      tags: ["messages"],
    },
  ],
});

/**
 * Reads the card of the system at an address that the host entered.
 * @param {string} address
 * @param {typeof fetch} fetcher
 * @returns {Promise<SystemFacts>}
 */
export async function fetchSystemFacts(address, fetcher) {
  if (!isLinkAddress(address)) {
    throw new RuleError(
      "bad_link_address",
      "The server can't use that address.",
      "Enter the full address as its owner gave it. It starts with https://, has a name and not a number, and has nothing after a ? or #.",
    );
  }
  const card = CARD.safeParse(await fetchCard(new URL(CARD_PATH, address).href, fetcher));
  const entries = (card.data?.capabilities.extensions ?? []).filter(
    ({ uri }) => uri === LINK_EXTENSION,
  );
  // An entry doesn't say which address it's for, so with two of them either could be the wrong system.
  if (entries.length > 1) throw refuseCard("That description has more than one system to link");
  const params = PARAMS.safeParse(entries[0]?.params);
  const publicKey = readPublicKey(params.data?.public_key);
  if (!params.success || publicKey === null) {
    throw refuseCard("That system's description has no name and key for a link");
  }
  const isThere = card.data?.supportedInterfaces.some(
    ({ url, protocolBinding, protocolVersion }) =>
      url === address && protocolBinding === "JSONRPC" && protocolVersion === "1.0",
  );
  if (isThere !== true) throw refuseCard("That system's description names another address");
  return { name: params.data.name, address, publicKey };
}

/** @param {string} problem */
const refuseCard = (problem) =>
  new RuleError(
    "bad_card",
    `${problem}.`,
    "Ask its owner to have their coding agent check it against the guide for linking a system, then try again.",
  );

/**
 * @param {string} address
 * @param {typeof fetch} fetcher
 * @returns {Promise<unknown>}
 */
async function fetchCard(address, fetcher) {
  try {
    const response = await fetcher(address, {
      headers: { Accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
    if (response.ok) return JSON.parse((await readBody(response, MAX_CARD_BYTES)) ?? "");
    await response.body?.cancel();
  } catch {
    // Reported below, like any other answer that isn't a card.
  }
  throw refuseCard(`There's no description of a system at ${address}`);
}

/**
 * A key as people compare it: the first half of its SHA-256 thumbprint (RFC 7638), without letters
 * that look alike. Finding another key with the same one isn't possible, but the server itself always
 * compares whole keys.
 * @param {import("./signed-json.js").PublicKey} publicKey
 */
export function writeFingerprint({ crv, kty, x }) {
  // RFC 7638 fixes these fields and their order.
  const digest = createHash("sha256").update(JSON.stringify({ crv, kty, x })).digest();
  const text = digest.subarray(0, FINGERPRINT_BYTES).toString("hex");
  return text.replace(/.{4}(?=.)/g, "$& ");
}
