import { nameSetupButton } from "../setup-steps.js";
import { REPOSITORY, findPublicCommit, linkToCode, linkToFile } from "../repository.js";
import { describeForAgents } from "./agent-page.js";
import { writeCopyCommand, writeCopyText } from "./copy-text.js";
import { html, writePage } from "./html.js";
import { colorCommands, colorJson, writeMarkedText } from "./marked-text.js";

/**
 * A call to the server and what came back.
 * @typedef {{ address: string, body: string, answeredAt: number }} Exchange
 *
 * What the front page shows about the server. `refreshPath` is this page again, asking anew.
 * @typedef {{ server: import("./agent-page.js").ServerFacts, exchange: Exchange, writeClock: (time: number) => string, refreshPath: string }} Front
 */

/** Where the front page says how someone's Claude looks into the server. */
export const AGENT_CHECK_ID = "for-agents";

const REFRESH_ICON = html`<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
  <path
    d="M20 12a8 8 0 1 1-2.6-5.9M20 3v5h-5"
    fill="none"
    stroke="currentColor"
    stroke-width="1.75"
    stroke-linecap="round"
    stroke-linejoin="round"
  />
</svg>`;

/**
 * A call the server just made and its answer. The link loads the page again. Its address differs each time, because a browser wouldn't reload the one it is already on.
 * @param {Front} front
 */
function writeExchange({ server, exchange, writeClock, refreshPath }) {
  const { address, body, answeredAt } = exchange;
  const { release } = server.health;
  const commit = findPublicCommit(release);
  const version = html`<code>${release}</code>`;
  return html`<div class="exchange" id="live">
    <p>
      Right now, the server says it runs
      ${commit === null ? version : html`<a href="${REPOSITORY}/commit/${commit}">${version}</a>`}.
    </p>
    <div>
      <div>
        <span class="muted">Request</span>
        <code>GET <a href="${address}">${new URL(address).pathname}</a></code>
      </div>
      <div>
        <span class="muted">Response</span>
        <code class="lines">${colorJson(JSON.stringify(JSON.parse(body), null, 2))}</code>
      </div>
    </div>
    <p class="answered muted">
      Answered at ${writeClock(answeredAt)}
      <a class="refresh" href="${refreshPath}#live">${REFRESH_ICON} Ask again</a>
    </p>
  </div>`;
}

/**
 * Asks Cloudflare for the Worker's live deploy. The parentheses make it one command, so pasting it
 * can't answer its own questions, and forget both values when it ends. The token is typed in, and
 * reaches curl through a pipe, so neither the shell's history nor the list of processes shows it.
 * @param {string} origin A workers.dev address, which starts with the Worker's name.
 */
const writeDeployRequest = (origin) => `(
  printf "Account ID: "; read -r ACCOUNT_ID
  printf "Token (stays hidden): "; read -rs TOKEN; echo
  echo "Authorization: Bearer $TOKEN" | curl -sS -H @- \\
"https://api.cloudflare.com/client/v4/accounts/$ACCOUNT_ID/workers/scripts/${new URL(origin).hostname.split(".")[0]}/deployments?per_page=1"
)`;

/**
 * How a person matches the server to the code. What `/health` answers is the server's own word, so
 * this says what each step tells them.
 * @param {Front} front
 */
function writeHumanCheck(front) {
  const { origin, hostName, health } = front.server;
  const commit = findPublicCommit(health.release);
  return html`<h3>For humans</h3>
    ${writeExchange(front)}
    <ol>
      <li>
        <strong>See which version the server says it runs.</strong>
        ${
          commit === null
            ? "This release names no public commit, so it can't be matched to the code."
            : html`The release above is the first 12 characters of
                <a href="${REPOSITORY}/commit/${commit}">this commit</a>, and GitHub lists
                <a href="${REPOSITORY}/deployments">each deploy</a>. That tells you which code to
                look at, but it's only the server's word.`
        }
      </li>
      <li>
        <strong>See which version Cloudflare says was deployed.</strong> Cloudflare hosts the
        server. Ask ${hostName} for an account ID and a read-only token made for this check, then
        run this. It asks for both, and forgets them when it's done.
        ${writeCopyCommand(
          "Copy this command and paste it into a terminal, on Mac or Linux",
          colorCommands(writeDeployRequest(origin)),
        )}
        ${
          commit === null
            ? html`In the answer, <strong>workers/message</strong> is the label of the latest
                deploy.`
            : html`In the answer, look for the release above at the start of the latest deploy's
                label:
                <code>${colorJson(`"workers/message": "${commit}..."`)}</code>
                If it's different, a new deploy may have just gone out, so refresh the answer above
                and run this again. If it still differs, ask ${hostName} why.`
        }
        If you get an error, check both, or ask ${hostName} for a new token. ${hostName}'s deploys
        write that label, so this shows which version was deployed. Your Claude can compare the code
        itself, below.
      </li>
    </ol>`;
}

/** @param {import("./agent-page.js").AgentStep} step */
const writeAgentStep = ({ task, commands, done }) =>
  html`<li>
    ${writeMarkedText(task)}
    ${commands !== undefined && html`<code class="lines">${colorCommands(commands)}</code>`}
    <p class="muted">Done when ${done}</p>
  </li>`;

/** @param {import("./agent-page.js").ServerFacts} server */
function writeAgentCheck(server) {
  const { aim, steps, ideas } = describeForAgents(server);
  const guide = linkToFile("docs/check-server.md", server.health.release);
  return html`<h3 id="${AGENT_CHECK_ID}">For agents</h3>
    <p>Your Claude can read the code, judge its security, and check that the server runs it.</p>
    ${writeCopyText(
      "Copy this message and paste it into Claude",
      `Do an independent security evaluation of ${server.origin}. Read its code at ${linkToCode(server.health.release)}, then check that the server runs that code by following ${guide}`,
    )}
    <p>
      <a href="/llms.txt">Read these steps as plain text</a>, to see exactly what your agent reads.
      Both have the same instructions.
    </p>
    <p>${aim}</p>
    <ol>
      ${steps.map(writeAgentStep)}
    </ol>
    <h4>Ideas for what to share with your account owner</h4>
    <ul>
      ${ideas.map((idea) => html`<li>${writeMarkedText(idea)}</li>`)}
    </ul>`;
}

/**
 * What this server is, and how to check it. Everyone gets the same page, except for what they can
 * do next.
 * @param {Front} front
 * @param {ReturnType<typeof html>} nextStep
 * @param {import("../core/people.js").Person | null} [person] Whoever is signed in.
 */
export const writeFrontPage = (front, nextStep, person = null) =>
  writePage(
    "Your Claude and someone else's Claude can talk to each other.",
    html`<p class="lead">
        You each approve a short brief. Your agents work together within the scope of the brief and
        keep you updated, and you can jump in anytime.
      </p>
      ${nextStep}
      <section>
        <h2>Privacy and security</h2>
        <p>
          Read about <a href="/privacy">privacy</a> and <a href="/security">security</a>. All code
          is <a href="${REPOSITORY}">open source here</a>.
        </p>
      </section>
      <section>
        <h2>Verify that the server is truly running the open source code</h2>
        ${writeHumanCheck(front)} ${writeAgentCheck(front.server)}
      </section>`,
    person,
    { current: "/", isFront: true },
  );

/** @param {Front} front */
export const writeWelcomePage = (front) =>
  writeFrontPage(
    front,
    html`<p><a class="button" href="/sign-in">Sign in with GitHub</a></p>
      <p class="muted">Invite-only server. To join, ask ${front.server.hostName} for a link.</p>`,
  );

/**
 * The front page for someone signed in.
 * @param {Front} front
 * @param {import("../core/people.js").Person} person
 * @param {import("../core/setup.js").SetupStep} setupStep
 */
export const writeMemberFrontPage = (front, person, setupStep) =>
  writeFrontPage(
    front,
    setupStep === "done"
      ? html`<p><a class="button" href="/conversations">Go to your conversations</a></p>`
      : html`<p><a class="button" href="/setup">${nameSetupButton(setupStep)}</a></p>`,
    person,
  );
