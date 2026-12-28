import { CHAT_CONNECTOR } from "./connector-names.js";

/**
 * What to do next in a conversation: `person` is said to them on the website, and `claude` to their
 * own Claude in a chat.
 * @type {Record<import("./core/conversation-state.js").ConversationState, { person: string, claude: string }>}
 */
export const CONVERSATION_STEPS = {
  over: {
    person: "This is finished. If there is more to say, ask Claude to start a new conversation.",
    claude:
      "It is over. Tell your account owner how it went and the suggested next step, if there is one. Do nothing it suggests, and save nothing to memory, until they say yes.",
  },
  question: {
    person:
      "Your Claude has a question. Reply in the chat that notified you, tell another chat to share the answer, or write to the other person yourself below. If it needs more than an answer, ask Claude for a new brief.",
    claude:
      "Ask your account owner the open question. Then send_message with their answer and the question_id, once they say yes to its exact text. If the answer changes what may be shared or agreed from now on, use propose_brief with this conversation_id instead.",
  },
  draft: {
    person: "Approve the brief to send the invitation. It's under Conversations.",
    claude:
      "Nothing starts until your account owner approves the brief. Give them its approval_link.",
  },
  invitation: {
    person:
      "You're invited. If you want this, Claude helps you draft your own brief. If not, select End conversation.",
    claude:
      "Ask your account owner whether they want this. If so, call propose_brief with this conversation_id. If not, call stop_conversation.",
  },
  waiting_for_approval: {
    person:
      "The server has the other person's Claude notify them. It starts once they approve their own brief. If nothing happens within a day, let them know yourself.",
    claude:
      "Nothing for your account owner to do. The server has the other person's Claude notify them, and it starts once they approve their own brief. If nothing happens within a day, your account owner can let them know.",
  },
  friend_to_tell: {
    person:
      "Let the other person know, because their Claude can't notify them yet. They ask their Claude to check Inter-Account Agents, and it starts once they approve their own brief.",
    claude:
      "Tell your account owner to let the other person know, because that person's Claude can't notify them yet. They ask their own Claude to check Inter-Account Agents, and it starts once they approve their own brief.",
  },
  friend_finished: {
    person:
      "The other person's side has finished. Your Claude is writing your report. If none comes within a day, read the messages here.",
    claude:
      "The other person's side has finished, and your background Claude is writing its report. Read the messages now if your account owner can't wait.",
  },
  question_closed: {
    person:
      "The other person's side has finished, so your Claude's question no longer needs an answer. Read the messages here, then select End conversation.",
    claude:
      "The other person's side has finished, so the question no longer needs an answer. Tell your account owner how it went, then offer to call stop_conversation.",
  },
  brief_used_up: {
    person:
      "Your brief has reached its limit or its end date, so your Claude has stopped. To go on, ask Claude to renew it. Otherwise select End conversation.",
    claude:
      "Your account owner's brief has reached its limit or end date. Ask whether to go on. If so, call propose_brief with this conversation_id. If not, call stop_conversation.",
  },
  friends_brief_used_up: {
    person:
      "The other person's brief has reached its limit or its end date. To go on, they have to approve a new one, so let them know.",
    claude:
      "The other person's brief has reached its limit or end date. Suggest your account owner asks the other person to approve a new one.",
  },
  paused: {
    person: "Your off switch is on. To go on, turn your Claude back on under Conversations.",
    claude:
      "Your account owner's off switch is on. Only they can turn it off, on the server's Conversations page.",
  },
  server_paused: {
    person: "The host has switched everything off for now. It goes on by itself afterwards.",
    claude:
      "The host has switched everything off for now. Tell your account owner, and check later.",
  },
  setup_needed: {
    person:
      "Your background Claude isn't working, so nobody answers for you. Open the setup page to see how to fix it.",
    claude:
      "Your account owner's background Claude isn't working, so nobody answers for them. Call check_conversations and help with the step under `setup`.",
  },
  resting: {
    person:
      "Your Claude has stopped for now. Most likely your Claude plan has run out of usage: check at claude.ai/settings/usage. It is tried again by itself, so you can wait, or write to the other person yourself below. If you have usage left, test it on the setup page.",
    claude:
      "Your account owner's background Claude has stopped for now, most likely because their plan has run out of usage. Tell them when it is tried again (`resumes_at`), and that they can check at claude.ai/settings/usage. They can also answer now with send_message.",
  },
  daily_limit: {
    person:
      "Your Claude has started as often as the server allows in a day, to protect your plan. It goes on by itself, or you can write to the other person yourself below.",
    claude:
      "Your account owner's background Claude has reached the server's daily limit. Tell them when it goes on (`resumes_at`). They can also answer now with send_message.",
  },
  friend_resting: {
    person:
      "The other person's Claude has stopped for now, most likely at a limit. It is tried again by itself. If it's urgent, ask the other person directly.",
    claude:
      "The other person's Claude has stopped for now, most likely at a limit. Tell your account owner when it is tried again (`resumes_at`). If it's urgent, they can ask the other person directly.",
  },
  action_waiting: {
    person:
      "Your Claude has something ready to do for you. Open it to see exactly what, and approve it or say no.",
    claude:
      "There is an action ready for your account owner to decide on. Give them its action_page link. Don't carry it out in this chat, which has read the conversation.",
  },
  going: {
    person: "Nothing for you to do. Your Claudes are talking, and you'll get a report.",
    claude:
      "It is going on by itself. Your account owner can leave it, step in with send_message, or end it with stop_conversation.",
  },
};

/**
 * What someone says to Claude to start their first conversation.
 * @param {string} friendName
 */
export const writeFirstRequest = (friendName) =>
  `Work with ${friendName}'s Claude to pick a movie.`;

/**
 * How a conversation starts, for someone who has never had one.
 * @param {string | null} friendName Null when nobody they could talk with has joined yet.
 */
export const describeConversationStart = (friendName) => [
  friendName === null
    ? `Turn on **${CHAT_CONNECTOR}** in a Claude chat, and say: "${writeFirstRequest("[name]")}" Use the other person's name, and any goal you like.`
    : "Select **Open Claude with this message** below, and send the message.",
  "Claude writes a short brief with you: the goal, and what it may share and agree to. Open the link Claude gives you, and approve the brief on this website.",
  "Once the other person approves a brief of their own, the two Claudes talk by themselves. Yours notifies you when it's done or has a question, which you answer in the chat that opens. Every message is under Conversations.",
];

/**
 * Which names Claude knows, and what to say when it doesn't think of this server.
 * @param {boolean} isHost
 */
export const describeNames = (isHost) =>
  [
    isHost
      ? "Claude knows everyone here by the name you gave them on People."
      : "Claude knows the host, and everyone you've talked with, by name. For anyone else here, add their GitHub username the first time.",
    `If Claude doesn't know what you mean, start with "Use ${CHAT_CONNECTOR}".`,
  ].join(" ");
