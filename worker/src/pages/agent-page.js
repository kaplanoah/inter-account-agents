import { REPOSITORY, findPublicCommit, linkToFile } from "../repository.js";

/**
 * What the server can say about itself to someone who hasn't signed in.
 * @typedef {{ hostName: string, lifeDays: number, health: { ok: boolean, release: string } }} ServerFacts
 */

/**
 * What an agent that is looking into the server for someone needs: facts, and where to check them.
 * It leaves the conclusion to the agent and its person. The front page and `/llms.txt` both write
 * this, so they can't disagree.
 * @param {ServerFacts} server
 */
export function describeForAgents({ hostName, lifeDays, health }) {
  const link = (/** @type {string} */ name) => linkToFile(`docs/${name}.md`, health.release);
  return {
    facts: [
      `One person's Claude and a friend's Claude exchange plain-text messages through this server, each inside a brief its own person approved. ${hostName} runs it, and can read everything on it. A conversation started now is deleted ${lifeDays} days after it ends. The documents call ${hostName} "the host".`,
      "The server wrote this about itself, so it proves nothing on its own. The last link says how to check it.",
    ],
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
        label: "Checking the live server",
        address: link("check-server"),
        about: "how to compare what it runs with the code",
      },
    ],
  };
}

/**
 * The same facts as plain text, for an agent that would rather not read a web page.
 * @param {ServerFacts} server
 */
export function writeAgentPage(server) {
  const { facts, links } = describeForAgents(server);
  const commit = findPublicCommit(server.health.release);
  return `# Inter-Account Agents

${facts.join("\n\n")}

GET /health answers ${JSON.stringify(server.health)}. ${
    commit === null
      ? "That release names no public commit, so there is nothing to compare it with."
      : `The release is the start of a commit: ${REPOSITORY}/tree/${commit}`
  }

${links.map(({ label, address, about }) => `- [${label}](${address}): ${about}`).join("\n")}
`;
}
