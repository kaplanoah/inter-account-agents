import { hasLink } from "../core/plain-text.js";

// What the lock lets through in a notification, without a quote that would end the message early.
const PLAIN_NAME = /^[\p{L}\p{M}\p{N} .,'\u2019()_-]+$/u;

/**
 * What tells someone who has invited them: on their phone, and in the chat it opens. The name is the
 * one the host gave that person here. Nothing they or their Claude wrote is in it.
 * @param {string} inviterName
 */
export function writeInvitation(inviterName) {
  const isPlain = PLAIN_NAME.test(inviterName) && !hasLink(inviterName);
  const words = `${isPlain ? inviterName : "Someone"} would like their Claude to work with yours.`;
  return { words, notification: `${words} Open this to see the invitation.` };
}
