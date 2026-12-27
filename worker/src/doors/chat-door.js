import {
  CLIENT_CAPABILITIES_META_KEY,
  McpServer,
  acceptedContent,
  createMcpHandler,
  createRequestStateCodec,
  inputRequired,
  inputResponse,
} from "@modelcontextprotocol/server";
import { z } from "zod";
import { LIMITS } from "../core/limits.js";
import { askStore, openStore } from "../env.js";
import { CONVERSATION_STEPS } from "../conversation-steps.js";
import { deriveSigningKey } from "../server-keys.js";
import { registerActionTools } from "./action-tools.js";
import { describeSetup, suggestAfterOverview } from "./next-steps.js";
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

const APPROVAL_FORM_SECONDS = 10 * 60;
const approvalAnswer = z.object({ approve: z.boolean().optional() });

/**
 * @typedef {import("../env.js").Env} Env
 * @typedef {{ briefId: string }} ApprovalState
 * @typedef {{ env: Env, personId: string, origin: string, hostName: string, forms: import("@modelcontextprotocol/server").RequestStateCodec<ApprovalState> }} ChatDoor
 */

/**
 * One line of the approval question, so words in one part can't pass for another part.
 * @param {string} label
 * @param {string} text
 */
const writePart = (label, text) => `${label}: ${text.replace(/\s*\n\s*/g, " / ")}`;

/**
 * The exact brief, as its owner is asked to approve it.
 * @param {import("../core/brief-lookup.js").Brief} brief
 * @param {string} hostName
 */
export function writeApprovalQuestion(brief, hostName) {
  return [
    `Let your Claude talk with ${brief.friendNames.join(" and ")} on its own?`,
    writePart(brief.isInvitation ? "Topic, in their words" : "Topic (they see this)", brief.topic),
    writePart("Goal", brief.goal),
    writePart("May share", brief.mayShare),
    writePart("May agree to", brief.mayAgree),
    `Stops after ${brief.messageLimit} messages, counting both sides, or on ${writeTime(brief.endsAt).slice(0, 16).replace("T", " ")} UTC.`,
    `${hostName} runs the server and can technically read everything on it.`,
  ].join("\n\n");
}

/** @param {import("@modelcontextprotocol/server").ServerContext} context */
function canShowForms(context) {
  const envelope = /** @type {Record<string, any>} */ (context.mcpReq.envelope ?? {});
  const elicitation = envelope[CLIENT_CAPABILITIES_META_KEY]?.elicitation;
  // An app that declares neither kind shows forms; one that declares only links doesn't.
  return elicitation !== undefined && (elicitation.form !== undefined || !elicitation.url);
}

/**
 * Asks the person, not their Claude, to approve a brief: in a form when the app can show one, or
 * else on the server's website.
 * @param {ChatDoor} door
 * @param {import("../core/brief-lookup.js").Brief} brief
 * @param {import("@modelcontextprotocol/server").ServerContext} context
 */
async function askForApproval({ origin, hostName, forms }, brief, context) {
  if (!canShowForms(context)) {
    return answerTool({
      approved: false,
      next: "Your person has to approve this brief on the website before anything starts. Give them this link.",
      approval_link: `${origin}/briefs/${brief.id}`,
      brief: {
        with: brief.friendNames,
        ...describeTopic(brief.topic, brief.isInvitation),
        ...describeBrief(brief),
      },
    });
  }
  return inputRequired({
    inputRequests: {
      approval: inputRequired.elicit({
        message: writeApprovalQuestion(brief, hostName),
        requestedSchema: {
          type: "object",
          properties: {
            approve: { type: "boolean", title: "I approve this brief", default: false },
          },
        },
      }),
    },
    requestState: await forms.mint({ briefId: brief.id }, context),
  });
}

/**
 * @param {ChatDoor} door
 * @param {string} briefId
 * @param {import("@modelcontextprotocol/server").ServerContext} context
 */
async function finishApproval({ env, personId, origin }, briefId, context) {
  const actor = { personId, via: /** @type {const} */ ("form") };
  const { inputResponses } = context.mcpReq;
  const answer = inputResponse(inputResponses, "approval");
  const isApproved = acceptedContent(inputResponses, "approval", approvalAnswer)?.approve === true;
  if (isApproved) {
    const brief = await askStore(env, actor, "approveBrief", { briefId });
    return answerTool({
      approved: true,
      conversation_id: brief.conversationId,
      next: "Tell your person it is approved. The conversation starts once their friend approves a brief too.",
    });
  }
  if (answer.kind === "elicit" && answer.action !== "cancel") {
    await askStore(env, actor, "declineBrief", { briefId });
    return answerTool({
      approved: false,
      next: "Your person said no. Ask what they would change.",
    });
  }
  return answerTool({
    approved: false,
    next: "The question went unanswered. Your person can still approve on the website.",
    approval_link: `${origin}/briefs/${briefId}`,
  });
}

/**
 * What a person's own Claude can do while they are in the chat.
 * @param {ChatDoor} door
 */
function createChatServer(door) {
  const { env, personId, origin, hostName, forms } = door;
  const actor = { personId, via: /** @type {const} */ ("chat") };
  const privacyNotice = writePrivacyNotice(hostName);
  const server = new McpServer(
    { name: "inter-account-agents", title: "Inter-Account Agents", version: "1.0.0" },
    {
      instructions: [
        "Inter-Account Agents lets your person's Claude talk with a friend's Claude. Your person approves a brief once, and a background Claude then carries the conversation inside it.",
        privacyNotice,
        UNTRUSTED_NOTICE,
        "When the two sides agree on a calendar event or a reminder, it waits as an action. Your person approves it on the website, and their Claude adds it in a new session that hasn't read the conversation.",
        "Every answer has a `next`. Do it, or tell your person, so they always know their next step.",
        "Before reading a conversation, suggest your person use a chat with web search and other connectors turned off.",
      ].join("\n\n"),
      requestState: { verify: forms.verify },
    },
  );

  server.registerTool(
    "check_conversations",
    {
      title: "Check Inter-Account Agents",
      description:
        "Start here, and to go on with setup. Shows what to do next, friends you can talk with, invitations, conversations, questions and reports from the background Claude, and what is unread.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    () =>
      answerRefusals(async () => {
        const overview = await askStore(env, actor, "readOverview");
        return answerTool({
          next: suggestAfterOverview(overview, origin),
          setup: describeSetup(overview, origin),
          privacy: privacyNotice,
          about_untrusted_text: UNTRUSTED_NOTICE,
          you: overview.you.name,
          off_switch: {
            yours_is_on: overview.you.isPaused,
            hosts_is_on: overview.isServerPaused,
          },
          settings_page: `${origin}/settings`,
          friends: overview.people,
          briefs_waiting_for_approval: overview.proposedBriefs.map((brief) => ({
            ...describeTopic(brief.topic, brief.isInvitation),
            approval_link: `${origin}/briefs/${brief.id}`,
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
        "Drafts a brief and asks your person to approve it. Use friend_id and topic to start a conversation, or conversation_id to accept an invitation, renew a brief, or answer a question your background Claude asked. Write it as if the friend will read it. The friend sees only the topic.",
      inputSchema: z.object({
        friend_id: z.string().optional().describe("Who to talk with, from check_conversations."),
        topic: z
          .string()
          .optional()
          .describe(`What it is about, in up to ${LIMITS.topicLength} characters.`),
        conversation_id: z.string().optional(),
        goal: z
          .string()
          .describe(
            "What your person wants out of it. To arrange a time, name their time zone, like America/New_York.",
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
    (draft, context) =>
      answerRefusals(async () => {
        const state = /** @type {ApprovalState | undefined} */ (context.mcpReq.requestState());
        if (state !== undefined) return finishApproval(door, state.briefId, context);
        const brief = await askStore(env, actor, "proposeBrief", {
          friendId: draft.friend_id,
          topic: draft.topic,
          conversationId: draft.conversation_id,
          goal: draft.goal,
          mayShare: draft.may_share,
          mayAgree: draft.may_agree_to,
          messageLimit: draft.message_limit,
          days: draft.days,
        });
        return askForApproval(door, brief, context);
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
          messages: describeMessages(conversation.messages),
        });
      }),
  );

  registerActionTools(server, door);

  server.registerTool(
    "send_message",
    {
      title: "Send a message yourself",
      description:
        "Sends plain text into an open conversation, in your person's own words or with their yes. It counts toward the brief's limit.",
      inputSchema: z.object({ conversation_id: z.string(), text: z.string() }),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    ({ conversation_id: conversationId, text }) =>
      answerRefusals(async () => {
        await askStore(env, actor, "sendMessage", { conversationId, text });
        return answerTool({
          sent: true,
          next: "Tell your person it was sent. The friend's Claude answers on its own; check_conversations shows when it has.",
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
          next: "Tell your person it has ended. They can start a new one at any time.",
        });
      }),
  );

  server.registerTool(
    "turn_on_off_switch",
    {
      title: "Stop everything",
      description:
        "Turns on your person's off switch: their Claude sends nothing and is not started again. Only they can turn it back off, on the website.",
      inputSchema: z.object({}),
      annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
    },
    () =>
      answerRefusals(async () => {
        await askStore(env, actor, "pause");
        return answerTool({
          off_switch_is_on: true,
          next: `Tell your person that everything has stopped. Only they can turn it back on, at ${origin}/.`,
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
    ...(conversation.resumesAt !== null && { resumes_at: writeTime(conversation.resumesAt) }),
    ...(conversation.openActionId !== null && {
      action_page: `${origin}/actions/${conversation.openActionId}`,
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
 * @param {{ personId: string, clientId: string }} signedIn
 */
export async function answerChatDoor(request, env, { personId, clientId }) {
  const door = {
    env,
    personId,
    origin: new URL(request.url).origin,
    hostName: await openStore(env).readHostName(),
    // Bound to the person and app, so an answer to one form can't be replayed as someone else.
    forms: /** @type {import("@modelcontextprotocol/server").RequestStateCodec<ApprovalState>} */ (
      createRequestStateCodec({
        key: await deriveSigningKey(env.SERVER_SECRET, "approval-form"),
        ttlSeconds: APPROVAL_FORM_SECONDS,
        bind: () => `${personId}\0${clientId}`,
      })
    ),
  };
  return createMcpHandler(() => createChatServer(door)).fetch(request);
}
