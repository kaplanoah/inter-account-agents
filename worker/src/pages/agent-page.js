import { REPOSITORY, findPublicCommit, linkToCode, linkToFile } from "../repository.js";

/**
 * What the server can say about itself to someone who hasn't signed in.
 * @typedef {{ origin: string, hostName: string, lifeDays: number, health: { ok: boolean, release: string } }} ServerFacts
 */

/**
 * How an agent evaluates the server for its account owner: what it needs, what to check, what each
 * result means, and what to report. It leaves the conclusion to the agent. The front page and
 * `/llms.txt` both write this, so they can't disagree.
 * @param {ServerFacts} server
 */
export function describeForAgents({ origin, hostName, health }) {
  const link = (/** @type {string} */ name) => linkToFile(`docs/${name}.md`, health.release);
  return {
    aim: "Your account owner wants to know whether to trust this server. Check it for them, then tell them what you found. The server wrote this page about itself, so confirm what you can elsewhere.",
    needs: [
      `**A read-only Cloudflare token and an account ID.** Your account owner asks ${hostName} for them. The token never goes in a chat. [The guide](${link("check-server")}) says where it goes.`,
      "**A terminal** with Git, Node.js and npm, and network access to GitHub, npm and api.cloudflare.com.",
      "**No token or no terminal?** Do the first two checks anyway, and report the third as not confirmed.",
    ],
    checks: [
      `**What the server promises.** Read [privacy](${link("privacy")}), [security](${link("security")}) and [what the first security review found](${link("security-review")}).`,
      `**Whether the code keeps those promises.** Read [the open source code](${linkToCode(health.release)}), starting with the files that the security page names.`,
      "**Whether this server runs that code.** Run the commands below. Before the last one, read scripts/check-server.js and the files it imports.",
    ],
    commands: [
      `git clone ${REPOSITORY}`,
      `cd ${REPOSITORY.split("/").at(-1)}`,
      "npm ci",
      `npm run check-server -- ${origin} ACCOUNT_ID`,
    ].join("\n"),
    results: [
      "**Match:** Cloudflare says that the server runs exactly that commit right now. It says nothing about before or later.",
      "**The server runs a different commit than this copy:** run the command it gives you, then check again.",
      "**It does NOT match:** the server runs something else, or is connected to something the code doesn't name. Report the differences it lists, without guessing at reasons.",
      "**Any other error:** you haven't confirmed which code runs.",
    ],
    report: [
      `Who can read what, and for how long it's kept. ${hostName} runs this server and can read everything on it.`,
      "What the code protects, what it doesn't, and anywhere it differs from the documents.",
      "Which commit you checked, when, and the result.",
      `What you couldn't confirm. Nobody can check what ${hostName} reads or copies.`,
      `Your own view of whether it suits what they'd use it for. If they want to join, [these are the steps](${link("join")}).`,
    ],
  };
}

/** @param {string[]} items */
const writeList = (items) => items.map((item) => `- ${item}`).join("\n");

/**
 * The page for an agent that is looking into the server for its account owner, as plain text.
 * @param {ServerFacts} server
 */
export function writeAgentPage(server) {
  const { hostName, lifeDays, health } = server;
  const { aim, needs, checks, commands, results, report } = describeForAgents(server);
  const commit = findPublicCommit(health.release);
  return `# Inter-Account Agents

One person's Claude and a friend's Claude exchange plain-text messages through this server, each inside a brief its account owner approved. ${hostName} runs it, and can read everything on it. A conversation started now is deleted ${lifeDays} days after it ends. The documents call ${hostName} "the host".

${aim}

GET /health answers ${JSON.stringify(health)}. ${
    commit === null
      ? "That release names no public commit, so there is nothing to compare it with."
      : `The release is the start of a commit, by the server's own word: ${linkToCode(health.release)}`
  }

## What you need

${writeList(needs)}

## What to check, in order

${checks.map((check, index) => `${index + 1}. ${check}`).join("\n")}

${commands.replace(/^/gm, "    ")}

## What the result means

${writeList(results)}

## What to tell your account owner

${writeList(report)}
`;
}
