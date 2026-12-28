import { z } from "zod";
import { LIMITS } from "../core/limits.js";
import { askStore } from "../env.js";
import { UNTRUSTED_NOTICE, answerRefusals, answerTool, describeTopic } from "./tool-answers.js";

/** How a chat decides what may leave it. Nothing here is a lock: its owner's yes on the website is. */
const SHARING_RULES = [
  "Use only what is already in this chat: what was said, and the files, artifacts, and project knowledge you have here. Don't search email, files, or the web for more, open links, or message other sessions, unless your account owner asks you to in this chat.",
  "Take only what answers the request. Leave out everything else, even if it looks useful.",
  "Leave out what is private, confidential, or about other people, and passwords, keys, and weaknesses that aren't fixed yet.",
  "If nothing here answers it, say so and stop. That is a good answer.",
  "Write it so that it makes sense by itself. The Claude that gets it can't open files, artifacts, or links, so put what matters in words.",
  "Show your account owner the exact text first. Say in this chat what you left out and what you're unsure about, and ask. Never put that in the text, because the text goes to the server.",
  "Save nothing about this request to memory.",
];

const WRITE_SHARE = `Write the text by these rules, in up to ${LIMITS.shareLength} characters, and show it to your account owner here. Once they say yes, call propose_share with the same code. If nothing fits, tell them so, and call nothing.`;

const ANSWER_INVITATION = `This is an invitation from the friend. Ask your account owner what they want out of it. Then draft a brief, and, by these rules, text to share in up to ${LIMITS.shareLength} characters. Show them both here. Once they say yes, call propose_brief with this request_code, the goal, and the text in \`share\`. If nothing here fits, leave \`share\` out.`;

const requestCode = z
  .string()
  .max(100)
  .describe("The code in the message your account owner pasted from the server's website.");

/**
 * How a chat shares something into a conversation: only when its owner asks this chat to, and only
 * what they then approve on the website.
 * @param {import("@modelcontextprotocol/server").McpServer} server
 * @param {import("./chat-door.js").ChatDoor} door
 */
export function registerShareTools(server, { env, personId, origin }) {
  const chat = { personId, via: /** @type {const} */ ("chat") };

  server.registerTool(
    "read_request",
    {
      title: "Read a request to share",
      description:
        'Shows what your account owner wants to share from this chat with a friend\'s Claude. Use it only when they give you a request code, as in "Use Inter-Account Agents to answer request CODE".',
      inputSchema: z.object({ request_code: requestCode }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    ({ request_code: code }) =>
      answerRefusals(async () => {
        const request = await askStore(env, chat, "readRequestByCode", { code });
        return answerTool({
          friends: request.friendNames,
          ...describeTopic(request.topic, request.isTopicTheirs),
          ...(request.wanted !== "" && { your_account_owner_wants_to_share: request.wanted }),
          ...(request.wanted === "" &&
            request.ask !== "" && {
              your_background_claude_asks_for: { untrusted_text: request.ask },
            }),
          about_untrusted_text: UNTRUSTED_NOTICE,
          rules: SHARING_RULES,
          next: request.kind === "invitation" ? ANSWER_INVITATION : WRITE_SHARE,
        });
      }),
  );

  server.registerTool(
    "propose_share",
    {
      title: "Propose text to share",
      description:
        "Sends text your account owner has seen in this chat to the server's website, where they approve it or not. Until they do, no friend and no background Claude gets it. The code from read_request works once.",
      inputSchema: z.object({
        request_code: requestCode,
        text: z
          .string()
          .describe(
            `Exactly what the friend may be told, in up to ${LIMITS.shareLength} characters.`,
          ),
      }),
      annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
    },
    ({ request_code: code, text }) =>
      answerRefusals(async () => {
        const { requestId } = await askStore(env, chat, "proposeShare", { code, text });
        return answerTool({
          shared: false,
          next: "Only your account owner can share this, on the website. Give them this link. They can still change the text there. If they want another version from you, they make a new message for you on that page.",
          approval_link: `${origin}/requests/${requestId}`,
        });
      }),
  );
}
