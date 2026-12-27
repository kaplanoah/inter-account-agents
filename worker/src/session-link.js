/**
 * Opens a new Claude Code session with a message filled in, for the person to send. The Claude app
 * opens it on a phone that has it, and the browser does otherwise. Spaces are %20, as in Claude's
 * own examples, because some apps show a + as it is.
 * @param {string} message
 */
export const writeSessionLink = (message) =>
  `https://claude.ai/code/new?q=${encodeURIComponent(message)}`;
