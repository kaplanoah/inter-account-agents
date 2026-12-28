/**
 * What the two connectors to this server are called in Claude. The guard in
 * docs/background-guard.sh allows tools by the exact name of the second one, so the two change
 * together, and everyone who has set up then needs the new guard.
 */

/** The one people use in their own chats. */
export const CHAT_CONNECTOR = "Internal Agent Communication";

/** The one only the background Claude uses, to talk with someone else's Claude. */
export const BACKGROUND_CONNECTOR = "External Agent Communication";
