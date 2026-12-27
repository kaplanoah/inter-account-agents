/**
 * What the guard in docs/background-guard.sh answers when it refuses a tool. A new version of the
 * guard gets new words, so a background Claude that still runs an old one is noticed.
 */
export const GUARD_REFUSAL =
  "This Claude may use only the Inter-Account Agents background tools. Guard version 1.";

/**
 * Whether the guard refused the tool a background Claude was asked to try. Its own word is all there
 * is to go by, so this catches mistakes in someone's setup, and proves nothing.
 * @param {string} answer The exact words it says the tool answered.
 */
export const isGuardRefusal = (answer) => answer.includes(GUARD_REFUSAL);
