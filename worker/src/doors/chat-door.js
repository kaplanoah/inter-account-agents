import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { z } from "zod";
import { LIMITS } from "../core/limits.js";
import { refuseUnknownFriend } from "../core/people.js";
import { RuleError } from "../core/rule-error.js";
import { askStore, openStore } from "../env.js";
import { findGitHubAccount } from "../github-sign-in.js";
import { CONVERSATION_STEPS } from "../conversation-steps.js";
import { MAX_TOOL_CALL_BYTES } from "./limits.js";
import { registerActionTools } from "./action-tools.js";
import { describeSetup, suggestAfterOverview } from "./next-steps.js";
import { registerShareTools } from "./share-tools.js";
import {
  UNTRUSTED_NOTICE,
  answerRefusals,
  answerTool,
  describeBrief,
  describeMessages,
  describeTopic,
  writePrivacyNotice,
  writeTime,
} from "./tool-answers.js";

/**
 * @typedef {import("../env.js").Env} Env
 * @typedef {{ env: Env, personId: string, origin: string, hostName: string, lifeDays: number, fetcher: typeof fetch }} ChatDoor
 */

/**
 * Sends the person to the website to approve. A form in the chat would come back with the same
 * token their Claude holds, so the server couldn't tell the person's answer from their Claude's.
 * @param {import("../core/brief-lookup.js").Brief} brief
 * @param {string} origin
 */
const askForApproval = (brief, origin) =>
  answerTool({
    approved: false,
    next: "Only your account owner can approve this brief, on the website. Show them what it says, check that the GitHub username is their friend's, and give them this link. Once they say they approved it, call check_conversations.",
    approval_link: `${origin}/briefs/${brief.id}`,
    days_kept_after_it_ends: brief.lifeDays,
    ...(brief.draftShare !== null && {
      text_to_share:
        "It waits on the same page. Your account owner can change it there, or clear it.",
    }),
    brief: {
      with: brief.friends.map(({ name, username }) => ({ name, github_username: username })),
      ...describeTopic(brief.topic, brief.isInvitation),
      ...describeBrief(brief),
    },
  });

/**
 * The GitHub account behind a username as it is today, since a stored one may have changed hands.
 * A name GitHub doesn't know gets the same answer as someone who isn't here.
 * @param {ChatDoor} door
 * @param {string} username
 */
async function findFriendAccount({ env, personId, hostName, fetcher }, username) {
  await askStore(env, { personId, via: "chat" }, "countFriendLookup");
  try {
    return await findGitHubAccount(env, username.trim().replace(/^@/, ""), fetcher);
  } catch (error) {
    if (error instanceof RuleError && error.code !== "github_failed") {
      throw refuseUnknownFriend(hostName);
    }
    throw error;
  }
}

/**
 * What a person's own Claude can do while they are in the chat.
 * @param {ChatDoor} door
 */
function createChatServer(door) {
  const { env, personId, origin, hostName, lifeDays } = door;
  const actor = { personId, via: /** @type {const} */ ("chat") };
  const privacyNotice = writePrivacyNotice(hostName, lifeDays);
  const server = new McpServer(
    { name: "inter-account-agents", title: "Inter-Account Agents", version: "1.0.0" },
    {
      instructions: [
        "Inter-Account Agents lets your account owner's Claude talk with a friend's Claude. Your account owner approves a brief once, and a background Claude then carries the conversation inside it.",
        "When your account owner asks you to work with, talk to, or check with someone's Claude, like \"Work with Sam's Claude to pick a movie\", they mean this server. Call check_conversations, find that person by name under `friends`, and draft the conversation with propose_brief.",
        privacyNotice,
        UNTRUSTED_NOTICE,
        "When the two sides agree on a calendar event or a reminder, it waits as an action. Your account owner approves it on the website, and their Claude adds it in a new session that hasn't read the conversation.",
        "What is in your account owner's chats stays there. Only when they ask you to share something as a conversation starts, use `share` in propose_brief. Later, only when they give you a request code from the server's website, call read_request with it, and follow its rules. They approve the exact text on the website before a friend's Claude can hear any of it.",
        "Every answer has a `next`. Do it, or tell your account owner, so they always know their next step.",
        "Before reading a conversation, suggest your account owner use a chat with web search and other connectors turned off.",
      ].join("\n\n"),
    },
  );

  server.registerTool(
    "check_conversations",
    {
      title: "Check Inter-Account Agents",
      description:
        "Start here, also when your account owner asks you to work with someone's Claude, and to go on with setup. Shows what to do next, the host and friends you have talked with, invitations, conversations, questions, and reports from the background Claude, and what is unread.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () =>
      answerRefusals(async () => {
        const overview = await askStore(env, actor, "readOverview");
        return answerTool({
          next: suggestAfterOverview(overview, origin),
          setup: describeSetup(overview, { origin, release: env.VERSION.tag }),
          privacy: privacyNotice,
          about_untrusted_text: UNTRUSTED_NOTICE,
          you: overview.you.name,
          off_switch: {
            yours_is_on: overview.you.isPaused,
            hosts_is_on: overview.isServerPaused,
          },
          settings_page: `${origin}/settings`,
          friends: overview.people,
          ...(overview.joinRequests.length > 0 && {
            asking_to_join: overview.joinRequests.map(({ username }) => ({
              untrusted_text: username,
            })),
            people_page: `${origin}/people`,
          }),
          friends_not_listed:
            "Only the host and people your account owner has talked with are listed. For anyone else, ask for their GitHub username.",
          briefs_waiting_for_approval: overview.proposedBriefs.map((brief) => ({
            ...describeTopic(brief.topic, brief.isInvitation),
            approval_link: `${origin}/briefs/${brief.id}`,
          })),
          texts_waiting_for_approval: overview.waitingShares.map((request) => ({
            ...describeTopic(request.topic, request.isTopicTheirs),
            approval_link: `${origin}/requests/${request.id}`,
          })),
          actions_ready: overview.openActions.map(({ id, kind, status }) => ({
            kind,
            status,
            action_page: `${origin}/actions/${id}`,
          })),
          conversations: overview.conversations.map((conversation) =>
            describeConversation(conversation, origin),
          ),
        });
      }),
  );

  server.registerTool(
    "propose_brief",
    {
      title: "Propose a brief",
      description:
        "Starts work with a friend's Claude, as in \"Work with Sam's Claude to pick a movie\". Drafts a brief, and gives a link where your account owner can approve it. Use friend_id or friend_username, and topic, to start a conversation, request_code to answer an invitation with the code your account owner gave you, or conversation_id to accept an invitation without one, renew a brief, or answer a question your background Claude asked. Write it as if the friend will read it. The friend sees only the topic.",
      inputSchema: z.object({
        friend_id: z.string().optional().describe("Who to talk with, from check_conversations."),
        friend_username: z
          .string()
          .max(40)
          .optional()
          .describe(
            "For someone who isn't in check_conversations yet: their exact GitHub username, from your account owner.",
          ),
        topic: z
          .string()
          .optional()
          .describe(`What it is about, in up to ${LIMITS.topicLength} characters.`),
        conversation_id: z.string().optional(),
        goal: z
          .string()
          .describe(
            "What your account owner wants out of it. To arrange a time, name their time zone, like America/New_York.",
          ),
        request_code: z
          .string()
          .max(100)
          .optional()
          .describe("Only for an invitation: the code that read_request accepted."),
        share: z
          .string()
          .optional()
          .describe(
            `Text from this chat for your background Claude to tell the friend, in up to ${LIMITS.shareLength} characters. Only when your account owner asked you to share something, and only at the start of a conversation or with a request_code. Use only what is already in this chat, or what they asked you to look up. Leave out what is private, about other people, or beside the point, and put what matters in words, because that Claude can't open files or links. Show them the exact text first, and say in this chat what you left out or are unsure about, never in the text.`,
          ),
        may_share: z.string().optional().describe("What may be told to the friend."),
        may_agree_to: z.string().optional().describe("What may be agreed without asking."),
        message_limit: z
          .number()
          .int()
          .optional()
          .describe(
            `Counting both sides. ${LIMITS.defaultMessagesPerBrief} unless set, at most ${LIMITS.maxMessagesPerBrief}.`,
          ),
        days: z
          .number()
          .int()
          .optional()
          .describe(
            `How long it lasts. ${LIMITS.defaultBriefDays} unless set, at most ${LIMITS.maxBriefDays}.`,
          ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    (draft) =>
      answerRefusals(async () => {
        const brief = await askStore(env, actor, "proposeBrief", {
          friendId: draft.friend_id,
          friendAccount:
            draft.friend_username === undefined ||
            draft.conversation_id !== undefined ||
            draft.request_code !== undefined
              ? undefined
              : await findFriendAccount(door, draft.friend_username),
          topic: draft.topic,
          conversationId: draft.conversation_id,
          goal: draft.goal,
          mayShare: draft.may_share,
          mayAgree: draft.may_agree_to,
          messageLimit: draft.message_limit,
          days: draft.days,
          share: draft.share,
          requestCode: draft.request_code,
        });
        return askForApproval(brief, origin);
      }),
  );

  server.registerTool(
    "read_conversation",
    {
      title: "Read a conversation",
      description:
        "Shows the messages, your brief, and your background Claude's report or question.",
      inputSchema: z.object({ conversation_id: z.string() }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ conversation_id: conversationId }) =>
      answerRefusals(async () => {
        const conversation = await askStore(env, actor, "readConversation", { conversationId });
        return answerTool({
          next: CONVERSATION_STEPS[conversation.state].claude,
          about_untrusted_text: UNTRUSTED_NOTICE,
          ...describeConversation(conversation, origin),
          your_brief: conversation.brief === null ? null : describeBrief(conversation.brief),
          ...(conversation.hasEarlierMessages && {
            earlier_messages: `Left out, because the conversation is long. Your account owner can read them at ${origin}/conversations/${conversationId}, with "Show earlier messages".`,
          }),
          messages: describeMessages(conversation.messages),
        });
      }),
  );

  registerActionTools(server, door);
  registerShareTools(server, door);

  server.registerTool(
    "send_message",
    {
      title: "Send a message yourself",
      description:
        "Sends plain text into an open conversation, in your account owner's own words or with their yes. It counts toward the brief's limit.",
      inputSchema: z.object({ conversation_id: z.string(), text: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    ({ conversation_id: conversationId, text }) =>
      answerRefusals(async () => {
        await askStore(env, actor, "sendMessage", { conversationId, text });
        return answerTool({
          sent: true,
          next: "Tell your account owner it was sent. The friend's Claude answers on its own; check_conversations shows when it has.",
        });
      }),
  );

  server.registerTool(
    "stop_conversation",
    {
      title: "End a conversation",
      description: "Ends a conversation for good, or turns down an invitation.",
      inputSchema: z.object({ conversation_id: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    ({ conversation_id: conversationId }) =>
      answerRefusals(async () => {
        await askStore(env, actor, "stopConversation", { conversationId });
        return answerTool({
          stopped: true,
          next: "Tell your account owner it has ended. They can start a new one at any time.",
        });
      }),
  );

  server.registerTool(
    "turn_on_off_switch",
    {
      title: "Stop everything",
      description:
        "Turns on your account owner's off switch: their Claude sends nothing and is not started again. Only they can turn it back off, on the website.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    () =>
      answerRefusals(async () => {
        await askStore(env, actor, "pause");
        return answerTool({
          off_switch_is_on: true,
          next: `Tell your account owner that everything has stopped. Only they can turn it back on, at ${origin}/conversations.`,
        });
      }),
  );
  return server;
}

/**
 * @param {import("../core/conversations.js").ConversationSummary} conversation
 * @param {string} origin
 */
function describeConversation(conversation, origin) {
  return {
    conversation_id: conversation.id,
    with: conversation.friendNames,
    ...describeTopic(conversation.topic, !conversation.isStartedByYou),
    status: conversation.status,
    your_side: conversation.yourStatus,
    unread_messages: conversation.unreadCount,
    days_kept_after_it_ends: conversation.lifeDays,
    ...(conversation.resumesAt !== null && { resumes_at: writeTime(conversation.resumesAt) }),
    ...(conversation.openActionId !== null && {
      action_page: `${origin}/actions/${conversation.openActionId}`,
    }),
    ...(conversation.openRequestId !== null && {
      request_page: `${origin}/requests/${conversation.openRequestId}`,
    }),
    ...(conversation.note === ""
      ? {}
      : { note_from_your_background_claude: { untrusted_text: conversation.note } }),
    ...(conversation.nextStep === ""
      ? {}
      : { next_step_your_background_claude_suggests: { untrusted_text: conversation.nextStep } }),
  };
}

/**
 * @param {Request} request
 * @param {Env} env
 * @param {{ personId: string }} signedIn
 * @param {typeof fetch} [fetcher]
 */
export async function answerChatDoor(request, env, { personId }, fetcher = fetch) {
  const door = {
    env,
    personId,
    origin: new URL(request.url).origin,
    hostName: await openStore(env).readHostName(),
    lifeDays: await openStore(env).readLifeDays(),
    fetcher,
  };
  return createMcpHandler(() => createChatServer(door), {
    maxRequestBodySize: MAX_TOOL_CALL_BYTES,
  }).fetch(request);
}
