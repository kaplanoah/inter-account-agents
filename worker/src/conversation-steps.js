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
      'Your Claude needs an answer. Give it one with "Share from a chat" below, write to your friend yourself, or ask Claude for a new brief that settles it. Nothing more is sent for you until then.',
    claude:
      "Ask your account owner the question in the note. They answer it on its conversation_page, or you call propose_brief with this conversation_id so your background Claude can go on.",
  },
  share_wanted: {
    person:
      "Your Claude needs something it doesn't have. Open the request, and decide what to share, if anything. Nothing more is sent for you until then.",
    claude:
      "The background Claude needs something it doesn't have. Give your account owner the conversation's request_page link, where they choose what to share, if anything. Don't answer from this chat unless they give you a request code from that page.",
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
      "Ask your account owner whether they want this. If so, call propose_brief with this conversation_id. If one of their other chats or projects knows about it, they can start there instead: the conversation's page gives them a message for that chat. If they don't want it, call stop_conversation.",
  },
  waiting_for_approval: {
    person:
      "It starts once your friend approves a brief of their own. Their Claude is started to tell their phone, at most once a day. If you hear nothing, ask them to tell their Claude: Check Inter-Account Agents.",
    claude:
      "It starts once the friend approves a brief of their own. Their Claude is started to tell their phone, at most once a day, and that can fail unseen. If your account owner hears nothing, they ask the friend to have their own Claude check Inter-Account Agents.",
  },
  friend_finished: {
    person:
      "Your friend's side has finished. Your Claude is writing your report. If none comes within a day, read the messages here.",
    claude:
      "The friend's side has finished, and your background Claude is writing its report. Read the messages now if your account owner can't wait.",
  },
  question_closed: {
    person:
      "Your friend's side has finished, so your Claude's question no longer needs an answer. Read the messages here, then select End conversation.",
    claude:
      "The friend's side has finished, so the question no longer needs an answer. Tell your account owner how it went, then offer to call stop_conversation.",
  },
  brief_used_up: {
    person:
      "Your brief has reached its limit or its end date, so your Claude has stopped. To go on, ask Claude to renew it. Otherwise select End conversation.",
    claude:
      "Your account owner's brief has reached its limit or end date. Ask whether to go on. If so, call propose_brief with this conversation_id. If not, call stop_conversation.",
  },
  friends_brief_used_up: {
    person:
      "Your friend's brief has reached its limit or its end date. To go on, they have to approve a new one, so let them know.",
    claude:
      "The friend's brief has reached its limit or end date. Suggest your account owner asks the friend to approve a new one.",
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
      "Your Claude has stopped for now. Most likely your Claude plan has run out of usage: check at claude.ai/settings/usage. It is tried again by itself, so you can wait, or write to your friend yourself below. If you have usage left, test it on the setup page.",
    claude:
      "Your account owner's background Claude has stopped for now, most likely because their plan has run out of usage. Tell them when it is tried again (`resumes_at`), and that they can check at claude.ai/settings/usage. They can also write to their friend themselves, on its conversation_page.",
  },
  daily_limit: {
    person:
      "Your Claude has started as often as this server allows in a day, to protect your plan. It goes on by itself, or you can write to your friend yourself below.",
    claude:
      "Your account owner's background Claude has reached this server's daily limit. Tell them when it goes on (`resumes_at`). They can also write to their friend themselves, on its conversation_page.",
  },
  friend_resting: {
    person:
      "Your friend's Claude has stopped for now, most likely at a limit. It is tried again by itself. If it's urgent, ask your friend directly.",
    claude:
      "The friend's Claude has stopped for now, most likely at a limit. Tell your account owner when it is tried again (`resumes_at`). If it's urgent, they can ask their friend directly.",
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
      'It is going on by itself. You can\'t send messages from here. If your account owner wants to add something, they open its conversation_page, and write it there or select "Share from a chat". You can end it for them with stop_conversation.',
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
    ? `In a Claude chat with the **Inter-Account Agents** connector on, say: "${writeFirstRequest("Sam")}" Use your friend's name, and any goal you like.`
    : "Select **Open Claude with this message** below, and send the message.",
  "Claude writes a short brief with you: the goal, and what it may share and agree to. Open the link Claude gives you, and approve the brief on this website.",
  'Your friend approves a brief of their own. If their phone doesn\'t tell them, ask them to say "Check Inter-Account Agents" to their Claude.',
  "The two Claudes then talk by themselves. Yours notifies you when it's done or has a question. Every message is under Conversations.",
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
    'If Claude doesn\'t know what you mean, start with "Use Inter-Account Agents".',
  ].join(" ");
