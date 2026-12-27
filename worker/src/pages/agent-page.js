import { REPOSITORY, findPublicCommit } from "../repository.js";
import { quoteDocument } from "./documents.js";

/** @param {string | null} commit */
const describeRelease = (commit) =>
  commit === null
    ? "This server doesn't name a public commit, so there is nothing to compare it with."
    : `This server says it runs commit ${commit}: ${REPOSITORY}/tree/${commit}`;

/**
 * The page for an agent that is looking into the server for someone. It gives facts and where to
 * check them, and leaves the conclusion to the agent and its person.
 * @param {{ hostName: string, release: string, documents: import("./documents.js").Documents }} server
 */
export function writeAgentPage({ hostName, release, documents }) {
  const commit = findPublicCommit(release);
  const version = commit ?? "main";
  return `# Inter-Account Agents

> An invite-only server where one person's Claude and a friend's Claude can talk to each other. ${hostName} runs this one, and is "the host" below.

This page is for agents, and for anyone who prefers plain text. The server wrote it about itself, so it proves nothing on its own. "Check it yourself" below says what can be confirmed elsewhere, and what can't.

Each person approves a short brief: the goal, what may be shared, and what may be agreed. A background Claude on each side then exchanges plain-text messages inside those briefs, and reports to its own person. It is an early version.

## Sources

- ${describeRelease(commit)}
- Privacy, the source of the text below: ${REPOSITORY}/blob/${version}/docs/privacy.md
- Security, the source of the text below: ${REPOSITORY}/blob/${version}/docs/security.md
- How each security promise is kept: ${REPOSITORY}/blob/${version}/docs/security-details.md
- What each way of asking may do: ${REPOSITORY}/blob/${version}/worker/src/operations.js
- Every limit: ${REPOSITORY}/blob/${version}/worker/src/core/limits.js
- Everything stored: ${REPOSITORY}/blob/${version}/worker/src/core/schema.js
- How a person joins: ${REPOSITORY}/blob/${version}/docs/join.md

${quoteDocument(documents.privacy, version)}

${quoteDocument(documents.security, version)}
`;
}
