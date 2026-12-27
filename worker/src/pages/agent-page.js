import { REPOSITORY, findPublicCommit, linkToFile } from "../repository.js";

/**
 * What the server can say about itself to someone who hasn't signed in.
 * @typedef {{ origin: string, hostName: string, lifeDays: number, health: { ok: boolean, release: string } }} ServerFacts
 */

/**
 * How an agent can check which code runs, and what to read. The front page and `/llms.txt` both write
 * this, so they can't disagree.
 * @param {ServerFacts} server
 */
export function describeForAgents({ origin, hostName, health }) {
  const link = (/** @type {string} */ name) => linkToFile(`docs/${name}.md`, health.release);
  return {
    before: `Only Cloudflare can say which code really runs. Your person asks ${hostName} for a read-only token and an account ID, and the token never goes in a chat. The guide below says where it goes. Before the last command, read scripts/check-server.js and the files it imports.`,
    commands: [
      `git clone ${REPOSITORY}`,
      `cd ${REPOSITORY.split("/").at(-1)}`,
      "npm ci",
      `npm run check-server -- ${origin} ACCOUNT_ID`,
    ].join("\n"),
    after: `A match is true only for that moment, and doesn't stop ${hostName} from reading what is stored.`,
    links: [
      {
        label: "Code",
        address: REPOSITORY,
        about: "all of it, open source",
      },
      {
        label: "Privacy",
        address: link("privacy"),
        about: "what is stored, for how long, and who can see it",
      },
      {
        label: "Security",
        address: link("security"),
        about: "what the server protects, and what it doesn't",
      },
      {
        label: "Security in detail",
        address: link("security-details"),
        about: "how the code keeps each promise",
      },
      {
        label: "Security review",
        address: link("security-review"),
        about: "what was found, and what is still open",
      },
      { label: "Joining", address: link("join"), about: "what an invited person sets up" },
      {
        label: "Guide to checking the server",
        address: link("check-server"),
        about: "where the token goes, and what a match means",
      },
    ],
  };
}

/**
 * The page for an agent that is looking into the server for someone. It gives facts and where to
 * check them, and leaves the conclusion to the agent and its person.
 * @param {ServerFacts} server
 */
export function writeAgentPage(server) {
  const { hostName, lifeDays, health } = server;
  const { before, commands, after, links } = describeForAgents(server);
  const commit = findPublicCommit(health.release);
  return `# Inter-Account Agents

One person's Claude and a friend's Claude exchange plain-text messages through this server, each inside a brief its own person approved. ${hostName} runs it, and can read everything on it. A conversation started now is deleted ${lifeDays} days after it ends. The documents call ${hostName} "the host".

The server wrote this about itself, so it proves nothing on its own.

## Verify that the server is truly running the open source code

GET /health answers ${JSON.stringify(health)}. ${
    commit === null
      ? "That release names no public commit, so there is nothing to compare it with."
      : `The release is the start of a commit, by the server's own word: ${REPOSITORY}/tree/${commit}`
  }

${before}

${commands.replace(/^/gm, "    ")}

${after}

## Read

${links.map(({ label, address, about }) => `- [${label}](${address}): ${about}`).join("\n")}
`;
}
