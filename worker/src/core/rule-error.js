/**
 * A request the rules refuse, for the person or Claude who asked. It says what went wrong and what
 * to do next, so nobody is left at a dead end.
 */
export class RuleError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {string} next
   */
  constructor(code, message, next) {
    super(message);
    this.name = "RuleError";
    this.code = code;
    this.next = next;
  }
}

/** The one answer for both "no such conversation" and "not yours", so neither can be told apart. */
export function refuseUnknownConversation() {
  return new RuleError(
    "not_found",
    "There is no conversation with that id that you are part of.",
    "Look at your list of conversations for the right one. It may have been deleted.",
  );
}

export function refuseOverConversation() {
  return new RuleError(
    "conversation_over",
    "That conversation is over.",
    "Start a new one if there is more to say.",
  );
}
