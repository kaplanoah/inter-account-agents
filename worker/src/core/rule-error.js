/** A request the rules refuse. Its message is written for the person or Claude who asked. */
export class RuleError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = "RuleError";
    this.code = code;
  }
}

/** The one answer for both "no such conversation" and "not yours", so neither can be told apart. */
export function refuseUnknownConversation() {
  return new RuleError("not_found", "There is no conversation with that id that you are part of.");
}
