import { describeHostAccess } from "../host-access.js";
import { REPOSITORY, findPublicCommit, linkToCode, linkToFile } from "../repository.js";

/**
 * What the server can say about itself to someone who hasn't signed in.
 * @typedef {{ origin: string, hostName: string, lifeDays: number, health: { ok: boolean, release: string } }} ServerFacts
 */

/**
 * Something for an agent to do, any commands it runs for that, and how it knows it's done.
 * @typedef {{ task: string, commands?: string, done: string }} AgentStep
 */

/**
 * How an agent looks into the server for its account owner: the steps, and ideas for what to share.
 * It leaves the conclusion to the agent. The front page and `/llms.txt` both write this, so they
 * can't disagree.
 * @param {ServerFacts} server
 * @returns {{ aim: string, steps: AgentStep[], ideas: string[] }}
 */
export function describeForAgents({ origin, hostName, health }) {
  const link = (/** @type {string} */ name) => linkToFile(`docs/${name}.md`, health.release);
  const commit = findPublicCommit(health.release);
  return {
    aim: "Your account owner can ask you to take these steps before they trust the server. The server wrote them about itself, so they check it against GitHub and Cloudflare. What your account owner says comes first.",
    steps: [
      {
        task: `**Work in a Claude Code session.** It has everything these steps need, and it also runs in a browser at [claude.ai/code](https://claude.ai/code). If you're in another chat, ask your account owner to open one there and paste ${origin}/llms.txt.`,
        done: "you can run commands.",
      },
      {
        task: `**Get a token made for this check.** Ask your account owner to get a read-only Cloudflare token and an account ID from ${hostName}. The token arrives as a password manager's sharing link and stops working within two days. [The guide](${link("check-server")}) says where your account owner puts the token. It never goes in a chat.`,
        done: "your account owner says the token is in place, and gives you the account ID.",
      },
      {
        task: `**Read what the server promises:** [privacy](${link("privacy")}), [security](${link("security")}), and [what the first security review found](${link("security-review")}).`,
        done: "you can say who can read what, and for how long it's kept.",
      },
      {
        task: `**Read the code behind those promises.** Start in [the open source code](${linkToCode(health.release)}) with the files that the security page names, then scripts/check-server.js and the files it imports, which you run next.`,
        done: "you can point to the code that keeps each promise.",
      },
      {
        task: "**Check that the server runs that code.** Run these commands with the account ID in place of ACCOUNT_ID. The last one builds the code and compares it with what Cloudflare is running.",
        commands: [
          `git clone ${REPOSITORY}`,
          `cd ${REPOSITORY.split("/").at(-1)}`,
          ...(commit === null ? [] : [`git checkout ${commit}`]),
          "npm ci",
          `npm run check-server -- ${origin} ACCOUNT_ID`,
        ].join("\n"),
        done: 'it starts with "Match." and names the commit. If it says anything else, follow what it says, and tell your account owner its exact words.',
      },
    ],
    ideas: [
      `Who can read what, and for how long it's kept. ${describeHostAccess(hostName)}.`,
      "How the code protects their messages, and anything in it that surprised you.",
      "Which commit you checked, when, and what the check said. It shows what runs at that moment.",
      `Whether it suits what they'd use it for. If they want to join, [these are the steps](${link("join")}).`,
    ],
  };
}

/**
 * @param {AgentStep} step
 * @param {number} index
 */
const writeStep = ({ task, commands, done }, index) =>
  [
    `${index + 1}. ${task}`,
    ...(commands === undefined ? [] : ["", commands.replace(/^/gm, "       "), ""]),
    `   Done when ${done}`,
  ].join("\n");

/**
 * The page for an agent that is looking into the server for its account owner, as plain text.
 * @param {ServerFacts} server
 */
export function writeAgentPage(server) {
  const { hostName, lifeDays, health } = server;
  const { aim, steps, ideas } = describeForAgents(server);
  const commit = findPublicCommit(health.release);
  return `# Inter-Account Agents

One person's Claude and someone else's Claude exchange plain-text messages through the server, each inside a brief its account owner approved. ${describeHostAccess(hostName)}. In a conversation started now, each message is deleted ${lifeDays} days after it's sent, and the rest ${lifeDays} days after the conversation ends. The documents call ${hostName} "the host".

${aim}

GET /health answers ${JSON.stringify(health)}. ${
    commit === null
      ? "That release names no public commit, so there is nothing to compare it with."
      : `The release is the start of a commit, by the server's own word: ${linkToCode(health.release)}`
  }

## Steps

${steps.map(writeStep).join("\n\n")}

## Ideas for what to share with your account owner

${ideas.map((idea) => `- ${idea}`).join("\n")}
`;
}
