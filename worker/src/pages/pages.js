import {
  ACTION_KINDS,
  writeActionLink,
  writeActionRequest,
  writeActionTime,
} from "../action-words.js";
import { LIMITS } from "../core/limits.js";
import { CONVERSATION_STEPS } from "../conversation-steps.js";
import { describeHostAccess } from "../host-access.js";
import { REPOSITORY, findPublicCommit, linkToFile } from "../repository.js";
import {
  SETUP_STEP_COUNT,
  describeSetupStep,
  guideSetupRequest,
  isGuided,
  writeSetupRequest,
} from "../setup-steps.js";
import { describeForAgents } from "./agent-page.js";
import { writeNewTabLink } from "./new-tab-link.js";
import { COPY_HINT, writeCopyCommand, writeCopyText } from "./copy-text.js";
import { html, writeAction, writePage } from "./html.js";
import { writeJoinLinks, writeJoinRequests } from "./join-pages.js";
import { colorCommands, colorJson, writeMarkedText } from "./marked-text.js";
import { writeProfileLink } from "./profile-link.js";

/**
 * @typedef {import("../core/people.js").Person} Person
 * @typedef {import("../setup-steps.js").Site} Site
 * @typedef {(time: number) => string} WriteTime
 */

/** @param {{ hostName: string, lifeDays: number }} server */
const writePrivacyText = ({ hostName, lifeDays }) =>
  html`<p>
      ${describeHostAccess(hostName)}, including your messages, briefs, and reports. It is encrypted
      on the way and where it's stored, which keeps others out, but not ${hostName}. The friend you
      talk with can keep what you send.
    </p>
    <p>
      Leave out passwords, financial and medical details, and confidential work. A conversation
      started now is deleted ${lifeDays} days after it ends, or when you or your friend deletes it.
      A deleted conversation can't be recovered from the server.
    </p>
    <p>
      Per the <a href="/privacy">privacy policy</a>, ${hostName} can change that to between
      ${LIMITS.minConversationLifeDays} and ${LIMITS.maxConversationLifeDays} days without asking,
      but only for conversations that start afterwards. Every brief and conversation shows its own
      retention duration.
    </p>`;

/** @param {string} hostName */
const writePrivacyReminder = (hostName) =>
  html`<p>
    ${describeHostAccess(hostName)}. More about
    <a href="/privacy">privacy</a> and <a href="/security">security</a>.
  </p>`;

const PRIVACY_LINKS = html`<p>
  More about <a href="/privacy">privacy</a> and <a href="/security">security</a>.
</p>`;

/**
 * A call to the server and what came back.
 * @typedef {{ address: string, body: string, answeredAt: number }} Exchange
 */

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
 * A call the server just made and its answer. This page has no scripts, so the link loads the page
 * again. Its address differs each time, because a browser wouldn't reload the one it is already on.
 * @param {string} release
 * @param {Exchange} exchange
 * @param {WriteTime} writeClock
 */
function writeExchange(release, { address, body, answeredAt }, writeClock) {
  const commit = findPublicCommit(release);
  const version = html`<code>${release}</code>`;
  return html`<div class="exchange" id="live">
    <p>
      Right now, this server says it runs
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
      <a class="refresh" href="/?at=${answeredAt}#live">${REFRESH_ICON} Ask again</a>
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
 * @param {import("./agent-page.js").ServerFacts} server
 * @param {Exchange} exchange
 * @param {WriteTime} writeClock
 */
function writeHumanCheck({ origin, hostName, health }, exchange, writeClock) {
  const commit = findPublicCommit(health.release);
  return html`<h3>For humans</h3>
    ${writeExchange(health.release, exchange, writeClock)}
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
        ${COPY_HINT}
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
  return html`<h3>For agents</h3>
    <p>Your Claude can compare the code itself.</p>
    ${writeCopyText(
      "Copy this message and paste it into Claude",
      `Check that ${server.origin} runs its open source code. Follow ${guide}`,
    )}
    ${COPY_HINT}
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
 * @param {import("./agent-page.js").ServerFacts} server
 * @param {Exchange} exchange What `/health` just answered.
 * @param {WriteTime} writeClock
 */
export const writeWelcomePage = (server, exchange, writeClock) =>
  writePage(
    "Your Claude and a friend's Claude can talk to each other.",
    html`<p class="lead">
        You each approve a short brief. Your agents work together within the scope of the brief and
        keep you updated, and you can jump in anytime.
      </p>
      <p><a class="button" href="/sign-in">Sign in with GitHub</a></p>
      <p class="muted">Invite-only server. To join, ask ${server.hostName} for a link.</p>
      <section>
        <h2>Privacy and security</h2>
        <p>
          Read about <a href="/privacy">privacy</a> and <a href="/security">security</a>. All code
          is <a href="${REPOSITORY}">open source here</a>.
        </p>
      </section>
      <section>
        <h2>Verify that the server is truly running the open source code</h2>
        ${writeHumanCheck(server, exchange, writeClock)} ${writeAgentCheck(server)}
      </section>`,
    null,
    { isFront: true },
  );

/**
 * @param {string} name
 * @param {{ hostName: string, lifeDays: number }} server
 * @param {string} returnTo
 */
export const writeJoinPage = (name, server, returnTo) =>
  writePage(
    `Before you join, ${name}`,
    html`<section>
      <h2>Who can see the content you share</h2>
      ${writePrivacyText(server)}
      <p>
        Your background Claude talks with your friend's Claude on its own, inside a brief you
        approve first. The nature of LLM prompts means there's a risk it could be tricked into
        sharing anything in that brief, so put in only what your friend may know. It uses your
        Claude plan, and you can stop it at any time.
      </p>
      ${PRIVACY_LINKS} ${writeAction("accept-privacy", { returnTo }, "I understand")}
    </section>`,
  );

/** @param {number} lifeDays */
const writeLife = (lifeDays) =>
  html`<p class="muted">
    The conversation is deleted ${lifeDays} days after it ends, or sooner if either of you deletes
    it.
  </p>`;

/**
 * Says what went wrong, what to do about it, and gives a button that goes there.
 * @param {string} title
 * @param {{ message: string, next: string, link: { label: string, href: string } }} problem
 * @param {Person | null} [person]
 */
export const writeProblemPage = (title, { message, next, link }, person = null) =>
  writePage(
    title,
    html`<section>
      <p>${message}</p>
      <p><strong>Next:</strong> ${next}</p>
      <p><a class="button" href="${link.href}">${link.label}</a></p>
    </section>`,
    person,
  );

const TASK_FORM = html`<form method="post" action="/do/save-wake-settings">
  <label>
    Fire URL
    <input name="fireUrl" type="url" autocomplete="off" required />
  </label>
  <label>
    Token
    <input name="key" type="password" autocomplete="off" required />
  </label>
  <button>Save</button>
</form>`;

/** @param {number} number The step someone is on. */
const writeProgress = (number) =>
  html`<div class="progress" aria-hidden="true">
      ${Array.from(
        { length: SETUP_STEP_COUNT },
        (_, index) => html`<span class="${index < number && "reached"}"></span>`,
      )}
    </div>
    <p class="muted">Setup, step ${number} of ${SETUP_STEP_COUNT}</p>`;

/** @param {string[]} texts */
const writeParagraphs = (texts) => texts.map((text) => html`<p>${text}</p>`);

/**
 * A message for Claude, with a button that opens Claude with it filled in.
 * @param {{ text: string, link: { label: string, href: string } }} request
 * @param {"button" | "button quiet"} style
 */
const writeClaudeRequest = ({ text, link }, style) =>
  html`<div class="actions">${writeNewTabLink(link.href, link.label, style)}</div>
    ${writeCopyText("Or copy this message and paste it into Claude", text)} ${COPY_HINT}`;

/** @param {{ label: string, text: string }[]} copy */
const writeCopies = (copy) =>
  copy.length > 0 &&
  html`${copy.map(({ label, text }) => writeCopyText(label, text))} ${COPY_HINT}`;

/** @param {string[]} steps */
const writeSteps = (steps) =>
  html`<ol>
    ${steps.map((step) => html`<li>${writeMarkedText(step)}</li>`)}
  </ol>`;

/**
 * The clicks of a step, for someone who does it without Claude's help.
 * @param {import("../setup-steps.js").ByHand} byHand
 * @param {unknown} doneButton
 */
const writeByHand = ({ steps, links, help = [], copy = [] }, doneButton) =>
  html`${writeSteps(steps)}
    <div class="actions">
      ${links.map(({ label, href }, index) =>
        writeNewTabLink(href, label, index === 0 ? "button" : "button quiet"),
      )}
      ${doneButton}
    </div>
    ${help.length > 0 && html`<h3>If you get stuck</h3>`} ${writeParagraphs(help)}
    ${writeCopies(copy)}`;

/**
 * The part of a step that only this page can do.
 * @param {import("../setup-steps.js").Here} here
 */
const writeHere = ({ title, text, steps, form, link }) =>
  html`${title && html`<h2>${title}</h2>`} ${text && html`<p>${text}</p>`}
  ${steps && writeSteps(steps)} ${form === "save_task" && TASK_FORM}
  ${form === "test_task" && html`<div class="actions">${writeAction("test-task", {}, "Test it")}</div>`}
  ${link && html`<p><a class="button" href="${link.href}">${link.label}</a></p>`}`;

/**
 * The address of the setup page, keeping what someone chose there.
 * @param {{ isByHand?: boolean, isChecking?: boolean }} choices
 */
const writeSetupAddress = ({ isByHand = false, isChecking = true }) => {
  const choices = [isByHand && "by=hand", !isChecking && "check=off"].filter(Boolean);
  return choices.length === 0 ? "/setup" : `/setup?${choices.join("&")}`;
};

/** @param {{ isChecking: boolean, isByHand: boolean }} page */
const writeCheckingNote = ({ isChecking, isByHand }) =>
  html`<p class="muted">
    ${
      isChecking
        ? "This page checks every few seconds, and moves on by itself."
        : "This page has stopped checking whether you've done it."
    }
    <a href="${writeSetupAddress({ isByHand, isChecking: !isChecking })}"
      >${isChecking ? "Stop checking" : "Check again"}</a
    >
  </p>`;

/**
 * A step that Claude can guide someone through, or that they do by hand.
 * @param {import("../setup-steps.js").GuidedStep} guide
 * @param {{ isChecking: boolean, isByHand: boolean }} page
 */
function writeGuidedStep({ instructions, claude, byHand, here }, { isChecking, isByHand }) {
  const doneButton =
    here === undefined &&
    html`<a class="button quiet" href="${writeSetupAddress({ isByHand })}">I've done it</a>`;
  // By hand, the clicks above already say where the form's values come from.
  const form = here && (isByHand ? { title: here.title, form: here.form, link: here.link } : here);
  return html`<section>
      ${writeParagraphs(instructions)}
      ${
        isByHand
          ? writeByHand(byHand, doneButton)
          : html`${writeParagraphs(claude.about)} ${writeClaudeRequest(claude, "button")}`
      }
      ${here === undefined && writeCheckingNote({ isChecking, isByHand })}
    </section>
    ${form && html`<section>${writeHere(form)}</section>`}
    <section>
      ${
        isByHand
          ? html`<a class="button quiet" href="/setup">Let Claude guide you instead</a>`
          : html`<a class="button quiet" href="${writeSetupAddress({ isByHand: true })}"
              >Do it manually</a
            >`
      }
    </section>`;
}

/**
 * Where someone is in setup, for the front page. The setup page has the rest.
 * @param {import("../setup-steps.js").StepGuide} guide
 */
const writeSetupStep = (guide) =>
  html`<section>
    ${writeProgress(guide.number)}
    <h2>${guide.title}</h2>
    <p><a class="button" href="/setup">Go on with setup</a></p>
  </section>`;

/**
 * What to do once setup is done and there are no conversations yet.
 * @param {ReturnType<import("../operations.js").Operations["readOverview"]["run"]>} overview
 */
function writeFirstConversation({ you, people }) {
  if (people.length > 0) {
    return html`<p>Start with something harmless, in a new chat with Claude.</p>
      ${writeCopyText(
        "Copy this message and paste it into Claude",
        `Use Inter-Account Agents to pick a movie with ${people[0].name}.`,
      )}
      ${COPY_HINT}`;
  }
  return you.isHost
    ? html`<p>Next, invite a friend.</p>
        <p><a class="button" href="/people">Invite someone</a></p>`
    : html`<p>To start, tell Claude your friend's GitHub username and what to talk about.</p>`;
}

/**
 * @param {ReturnType<import("../operations.js").Operations["readOverview"]["run"]>} overview
 * @param {{ site: Site, writeTime: WriteTime, isChecking: boolean, isByHand: boolean }} page
 *   `isChecking` when the page loads again by itself, and `isByHand` when someone chose to do it
 *   without Claude's help.
 */
export function writeSetupPage(overview, { site, writeTime, isChecking, isByHand }) {
  const guide = describeSetupStep(overview.setupStep, site);
  if (guide === null) {
    return writePage(
      "You're set up",
      html`${writeHold(overview.hold, writeTime)}
        <section>
          <p>Everything is connected, and your background Claude has answered.</p>
          ${writeFirstConversation(overview)}
        </section>`,
      overview.you,
    );
  }
  return writePage(
    guide.title,
    isGuided(guide)
      ? writeGuidedStep(guide, { isChecking, isByHand })
      : html`<section>
            ${writeParagraphs(guide.instructions)} ${guide.here && writeHere(guide.here)}
            ${isChecking && writeCheckingNote({ isChecking, isByHand })}
          </section>
          <section>
            <h2>Want help?</h2>
            ${writeClaudeRequest(guideSetupRequest(site, guide, []), "button quiet")}
          </section>`,
    overview.you,
    { above: writeProgress(guide.number), hasCopyButtons: true },
  );
}

/**
 * Why someone's background Claude isn't answering for now, and what they can do.
 * @param {import("../core/holds.js").Hold | null} hold
 * @param {WriteTime} writeTime
 */
function writeHold(hold, writeTime) {
  if (hold === null) return null;
  return html`<section class="notice">
    <h2>Your background Claude has stopped for now</h2>
    ${
      hold.reason === "daily_limit"
        ? html`<p>
            It has started ${LIMITS.wakeupsPerPersonPerDay} times in a day, which is the most this
            server allows, to protect your Claude plan.
          </p>`
        : html`<p>
              Most likely your Claude plan has run out of usage.
              ${writeNewTabLink("https://claude.ai/settings/usage", "Check your usage")}. If you
              have some left, test it now.
            </p>
            <div class="actions">${writeAction("test-task", {}, "Test it", "quiet")}</div>`
    }
    <p>
      <strong>Next:</strong> nothing, if you can wait. It goes on by itself at
      ${writeTime(hold.until)}. Until then, you can write to your friend yourself.
    </p>
  </section>`;
}

/** @type {Record<string, string>} */
const STATUS_WORDS = {
  draft: "Waiting for your approval",
  invited: "Waiting for everyone to approve a brief",
  open: "Open",
  closing: "Finishing",
  ended: "Over",
};

/**
 * @param {ReturnType<import("../operations.js").Operations["readOverview"]["run"]>} overview
 * @param {Site} site
 * @param {WriteTime} writeTime
 */
export function writeHomePage(overview, site, writeTime) {
  const { you, conversations, openActions, proposedBriefs, isServerPaused, setupStep, hold } =
    overview;
  const guide = describeSetupStep(setupStep, site);
  return writePage(
    "Conversations",
    html`${
        isServerPaused &&
        html`<p class="notice">The host has switched off all sending and wake-ups for now.</p>`
      }
      ${
        overview.joinRequests.length > 0 &&
        html`<section>
          <h2>Someone wants to join</h2>
          <p><a class="button" href="/people">See who</a></p>
        </section>`
      }
      ${guide !== null && writeSetupStep(guide)} ${guide === null && writeHold(hold, writeTime)}
      ${
        proposedBriefs.length > 0 &&
        html`<section>
          <h2>Waiting for your approval</h2>
          <ul class="plain">
            ${proposedBriefs.map(
              ({ id, topic, friends }) =>
                html`<li>
                  <a href="/briefs/${id}">${topic}</a>
                  <div class="muted">With ${friends.map(({ name }) => name).join(", ")}</div>
                  <div class="actions">
                    <a class="button" href="/briefs/${id}">Read the brief</a>
                  </div>
                </li>`,
            )}
          </ul>
        </section>`
      }
      ${
        openActions.length > 0 &&
        html`<section>
          <h2>Ready to add</h2>
          <ul class="plain">
            ${openActions.map(
              (action) =>
                html`<li>
                  <a href="/actions/${action.id}">${action.title}</a>
                  <div class="muted">${writeActionTime(action)}</div>
                </li>`,
            )}
          </ul>
        </section>`
      }
      <section>
        <h2>All conversations</h2>
        ${
          conversations.length === 0
            ? guide === null
              ? writeFirstConversation(overview)
              : html`<p>None yet. Finish setup first.</p>`
            : html`<ul class="plain">
                ${conversations.map(writeConversationLine)}
              </ul>`
        }
      </section>
      <section>
        <h2>Off switch</h2>
        <p>
          ${
            you.isPaused
              ? "It is on. Your Claude sends nothing and is not started."
              : "Stops your Claude from sending anything or starting."
          }
        </p>
        ${
          you.isPaused
            ? writeAction("unpause", {}, "Turn my Claude back on")
            : writeAction("pause", {}, "Stop my Claude now", "danger")
        }
      </section>`,
    you,
  );
}

/** @type {Partial<Record<import("../core/conversation-state.js").ConversationState, string>>} */
const CONVERSATION_LINE_WORDS = {
  question: "Your Claude has a question",
  action_waiting: "Ready to add",
  resting: "Your Claude has stopped for now",
  daily_limit: "Your Claude has stopped for now",
  friend_resting: "Your friend's Claude has stopped for now",
};

/** @param {import("../core/conversations.js").ConversationSummary} conversation */
function writeConversationLine({ id, topic, friendNames, status, state, unreadCount }) {
  const parts = [
    `With ${friendNames.join(", ")}`,
    CONVERSATION_LINE_WORDS[state] ?? STATUS_WORDS[status],
    unreadCount > 0 ? `${unreadCount} unread` : null,
  ];
  return html`<li>
    <a href="/conversations/${id}">${topic}</a>
    <div class="muted">${parts.filter((part) => part !== null).join(" - ")}</div>
  </li>`;
}

/**
 * @param {import("../core/brief-lookup.js").Brief} brief
 * @param {WriteTime} writeTime
 */
const writeBriefDetails = (brief, writeTime) =>
  html`<dl>
    <dt>Goal</dt>
    <dd>${brief.goal}</dd>
    <dt>Your Claude may share</dt>
    <dd>${brief.mayShare}</dd>
    <dt>Your Claude may agree to</dt>
    <dd>${brief.mayAgree}</dd>
    <dt>Stops after</dt>
    <dd>${brief.messageLimit} messages, counting both sides (${brief.messagesUsed} so far)</dd>
    <dt>Ends</dt>
    <dd>${writeTime(brief.endsAt)}</dd>
  </dl>`;

/**
 * @param {import("../core/brief-lookup.js").Brief} brief
 * @param {Person} person
 * @param {WriteTime} writeTime
 */
export function writeBriefPage(brief, person, writeTime) {
  const topicLabel = brief.isInvitation ? "Topic, in their words" : "Topic, which they see";
  return writePage(
    brief.status === "proposed" ? "Approve this brief?" : "Brief",
    html`<section>
      <dl>
        <dt>With</dt>
        ${brief.friends.map(
          ({ name, username }) =>
            html`<dd>${name} ${username !== null && writeProfileLink(username)}</dd>`,
        )}
        <dt>${topicLabel}</dt>
        <dd>${brief.topic}</dd>
      </dl>
      ${writeBriefDetails(brief, writeTime)}
      ${
        brief.status === "proposed"
          ? html`<p>
                If you approve, your Claude talks with theirs on its own until this ends. It can't
                change the brief.
              </p>
              ${writeLife(brief.lifeDays)}
              <div class="actions">
                ${writeAction("approve-brief", { briefId: brief.id }, "Approve")}
                ${writeAction("decline-brief", { briefId: brief.id }, "Decline", "quiet")}
              </div>`
          : html`<p>
              This brief is ${brief.status}.
              <a href="/conversations/${brief.conversationId}">See the conversation</a>
            </p>`
      }
    </section>`,
    person,
  );
}

/** @param {import("../core/agreed-actions.js").AgreedAction} action */
const writeActionDetails = (action) =>
  html`<dl>
    <dt>What</dt>
    <dd>${action.title}</dd>
    <dt>When</dt>
    <dd>${writeActionTime(action)}</dd>
    ${
      action.place !== "" &&
      html`<dt>Where</dt>
        <dd>${action.place}</dd>`
    }
  </dl>`;

/**
 * What to do about an action now.
 * @param {import("../core/agreed-actions.js").AgreedAction} action
 */
function writeActionStep({ id, status, isExpired, changedAt }) {
  const approval = { actionId: id, seenAt: String(changedAt) };
  const approveAgain = writeAction("approve-action", approval, "Approve again");
  const didIt = writeAction("finish-action", { actionId: id }, "It's in my calendar", "quiet");
  const decline = writeAction("decline-action", { actionId: id }, "No, don't add it", "quiet");
  if (status === "done") return html`<p>This is done. Nothing is left to do.</p>`;
  if (status === "declined") {
    return html`<p>
      You said no, so nothing was added. If you want it after all, add it yourself.
    </p>`;
  }
  if (isExpired) {
    return html`<p>This time has passed, so it can't be added any more. Nothing is left to do.</p>`;
  }
  if (status === "proposed") {
    return html`<p>
        Your background Claude suggests this after talking with your friend's. Check the day and
        time. Nothing is added until you approve.
      </p>
      <div class="actions">${writeAction("approve-action", approval, "Approve")} ${decline}</div>`;
  }
  if (status === "approved") {
    return html`<p>
        <strong>Approved. One step left:</strong> open Claude and send the message that's filled in.
        Your own Claude then adds it.
      </p>
      <p>The session needs your Inter-Account Agents and calendar connectors on.</p>
      ${writeClaudeRequest(
        { text: writeActionRequest(id), link: { label: "Open Claude", href: writeActionLink(id) } },
        "button",
      )}
      <div class="actions">${didIt} ${decline}</div>`;
  }
  return html`<p>
      ${
        status === "started"
          ? "Your Claude has picked this up. If it doesn't tell you it's done, look in your calendar first. If it isn't there, approve it again."
          : "Your Claude couldn't add it. Connect a calendar to Claude and approve it again, or add it yourself."
      }
    </p>
    <p>${writeNewTabLink("https://claude.ai/customize/connectors", "Your Claude connectors")}</p>
    <div class="actions">${approveAgain} ${didIt} ${decline}</div>`;
}

/**
 * @param {import("../core/agreed-actions.js").AgreedAction} action
 * @param {Person} person
 */
export const writeActionPage = (action, person) =>
  writePage(
    ACTION_KINDS[action.kind].question,
    html`<section>${writeActionDetails(action)} ${writeActionStep(action)}</section>
      <p><a href="/conversations/${action.conversationId}">See the conversation</a></p>`,
    person,
  );

/** @type {Record<string, string>} */
const WRITER_WORDS = { chat: "in a chat", page: "on this website", background: "on its own" };

/**
 * @param {ReturnType<import("../operations.js").Operations["readConversation"]["run"]>} conversation
 * @param {Person} person
 * @param {WriteTime} writeTime
 */
export function writeConversationPage(conversation, person, writeTime) {
  const {
    id,
    topic,
    friendNames,
    status,
    yourStatus,
    note,
    nextStep,
    state,
    resumesAt,
    openActionId,
    brief,
    messages,
    pagesBack,
    hasEarlierMessages,
    lifeDays,
  } = conversation;
  const isOver = status === "ended" || yourStatus === "done";
  return writePage(
    topic,
    html`<p class="muted">With ${friendNames.join(", ")} - ${STATUS_WORDS[status]}</p>
      ${writeLife(lifeDays)}
      <section class="notice">
        <p><strong>Next:</strong> ${CONVERSATION_STEPS[state].person}</p>
        ${resumesAt !== null && html`<p>It is tried again at ${writeTime(resumesAt)}.</p>`}
        ${
          openActionId !== null &&
          html`<p><a class="button" href="/actions/${openActionId}">See what it is</a></p>`
        }
        ${state === "setup_needed" && html`<p><a class="button" href="/setup">Open setup</a></p>`}
      </section>
      ${
        note !== "" &&
        html`<section>
          <h2>${yourStatus === "needs_owner" ? "Your Claude asks" : "Your Claude's report"}</h2>
          <p class="words">${note}</p>
          ${
            nextStep !== "" &&
            html`<h2>What your Claude suggests you do</h2>
              <p class="words">${nextStep}</p>
              <p class="muted">
                Your background Claude wrote this after reading your friend's messages. Decide for
                yourself whether to do it, and don't paste it to a Claude.
              </p>
              ${writeCopyText(
                "For help with it, copy this message and paste it into Claude",
                `Check Inter-Account Agents and help me with the next step for conversation ${id}.`,
              )}
              ${COPY_HINT}`
          }
        </section>`
      }
      <section>
        <h2>Messages</h2>
        ${
          hasEarlierMessages &&
          html`<p>
            <a href="/conversations/${id}?back=${pagesBack + 1}">Show earlier messages</a>
          </p>`
        }
        ${
          messages.length === 0
            ? html`<p>${pagesBack > 0 ? "There are none this far back." : "None yet."}</p>`
            : html`<ul class="plain">
                ${messages.map(
                  ({ senderName, isFromYou, via, text, sentAt }) =>
                    html`<li>
                      <div class="muted">
                        ${isFromYou ? "Your side" : senderName}, ${WRITER_WORDS[via]},
                        ${writeTime(sentAt)}
                      </div>
                      <p class="words">${text}</p>
                    </li>`,
                )}
              </ul>`
        }
        ${pagesBack > 0 && html`<p><a href="/conversations/${id}">Show the newest messages</a></p>`}
        ${
          status === "open" &&
          !isOver &&
          html`<form method="post" action="/do/send-message">
            <input type="hidden" name="conversationId" value="${id}" />
            <label>
              Step in with your own message
              <textarea name="text" maxlength="${LIMITS.messageLength}" required></textarea>
            </label>
            <button>Send</button>
          </form>`
        }
      </section>
      ${
        brief !== null &&
        html`<section>
          <h2>Your brief</h2>
          ${writeBriefDetails(brief, writeTime)}
        </section>`
      }
      <section>
        <h2>End or delete</h2>
        <p>Deleting removes the messages, briefs, and reports for everyone in it.</p>
        <div class="actions">
          ${!isOver && writeAction("stop-conversation", { conversationId: id }, "End it", "quiet")}
          ${writeAction("delete-conversation", { conversationId: id }, "Delete for everyone", "danger")}
        </div>
      </section>`,
    person,
  );
}

/**
 * @param {ReturnType<import("../operations.js").Operations["readOverview"]["run"]>} overview
 * @param {string} origin
 */
export function writeSettingsPage({ you, hostName, hasBackgroundClaude, setupStep }, origin) {
  return writePage(
    "Settings",
    html`<section>
        <h2>Your Claude</h2>
        ${
          setupStep === "done"
            ? html`<p>Everything is connected, and your background Claude works.</p>`
            : html`<p>Setup isn't finished.</p>`
        }
        <p>
          <a class="button ${setupStep === "done" && "quiet"}" href="/setup"
            >${setupStep === "done" ? "See setup" : "Go on"}</a
          >
        </p>
        ${writeCopies([
          { label: "Address for your chats", text: `${origin}/mcp` },
          { label: "Address for the background task only", text: `${origin}/background/mcp` },
        ])}
      </section>
      ${
        hasBackgroundClaude &&
        html`<section>
          <h2>Replace the background task's Fire URL and token</h2>
          ${TASK_FORM}
          <div class="actions">
            ${writeAction("test-task", {}, "Test it", "quiet")}
            ${writeAction("forget-wake-settings", {}, "Remove background Claude", "danger")}
          </div>
        </section>`
      }
      <section>
        <h2>Hear from your Claude on your phone</h2>
        <p>
          Your background Claude can notify you through the Claude app when it finishes or has a
          question. Install the app, sign in with the same Claude account, and allow notifications.
          Everything it reports is on this website too.
        </p>
      </section>
      <section>
        <h2>Sign every Claude out</h2>
        <p>Disconnects every Claude signed in as you. Reconnect the ones you still use.</p>
        ${writeAction("disconnect", {}, "Disconnect all", "danger")}
      </section>
      <section>
        <h2>Start setup again</h2>
        <p>Disconnects everything and takes you back to the first step. Conversations stay.</p>
        ${writeAction("ask-start-setup-again", {}, "Start again", "quiet")}
      </section>
      <section>
        <h2>Sign every browser out</h2>
        <p>Signs you out of this website everywhere, here too. Then sign in again.</p>
        ${writeAction("sign-out-everywhere", {}, "Sign out everywhere", "danger")}
      </section>
      <section>
        <h2>Privacy and security</h2>
        ${writePrivacyReminder(hostName)}
      </section>`,
    you,
  );
}

/** @param {Person} person */
export const writeStartAgainPage = (person) =>
  writePage(
    "Start setup again?",
    html`<section>
      <p>
        This disconnects every Claude signed in as you, and forgets your background task's Fire URL
        and token. Disconnecting can take about a minute. Until you're done, your Claude sends
        nothing, and nothing new reaches it.
      </p>
      <p>Your conversations stay, and go on once you've finished. You stay a member.</p>
      <p>
        <strong>Next:</strong> in Claude, delete the two Inter-Account Agents connectors and the
        background task, so you don't end up with two of each. This page can't do that for you.
      </p>
      <div class="actions">
        ${writeAction("start-setup-again", {}, "Disconnect and start again", "danger")}
        <a class="button quiet" href="/settings">Go back</a>
      </div>
    </section>`,
    person,
  );

/**
 * Shows the host which account they are about to let in, since a typo can be someone else's name.
 * @param {{ username: string, name: string }} invitation
 * @param {Person} host
 */
export const writeInvitePage = ({ username, name }, host) =>
  writePage(
    `Invite ${name}?`,
    html`<section>
      <p>GitHub has this account: ${writeProfileLink(username)}</p>
      <p>Open it and check that it's your friend's. Whoever owns it can join as ${name}.</p>
      <div class="actions">
        ${writeAction("invite-person", { username, name }, `Invite @${username}`)}
        <a class="button quiet" href="/people">Go back</a>
      </div>
    </section>`,
    host,
  );

/**
 * @param {{ people: (Person & { username: string | null })[], links: { id: string, expiresAt: number }[], overview: ReturnType<import("../operations.js").Operations["readOverview"]["run"]> }} here
 * @param {{ site: Site, writeTime: WriteTime }} page
 */
export function writePeoplePage({ people, links, overview }, { site, writeTime }) {
  const { you, joinRequests, isServerPaused, lifeDays } = overview;
  return writePage(
    "People",
    html`${writeJoinRequests(joinRequests, { maxNameLength: LIMITS.nameLength, writeTime })}
      <section>
        <h2>Invite a friend</h2>
        <p>
          Send them a link. They sign in with GitHub behind it, which gives you their username, and
          then you let them in here.
        </p>
        ${writeAction("make-join-link", {}, "Make a link")} ${writeJoinLinks(links, writeTime)}
        <details>
          <summary>I know their GitHub username</summary>
          <form method="post" action="/do/find-person">
            <label>
              GitHub username
              <input name="username" autocomplete="off" autocapitalize="none" required />
            </label>
            <label>
              What everyone here calls them
              <input name="name" maxlength="${LIMITS.nameLength}" autocomplete="off" required />
            </label>
            <button>Find them</button>
          </form>
          <p>Then send them the message below. Their Claude does the rest with them.</p>
          ${writeCopyText(
            "Copy this message and send it to your friend",
            `Let's have our Claudes talk to each other. Open claude.ai/code, or Code in the Claude app, start a session, and paste this: "${writeSetupRequest(site)}"`,
          )}
          ${COPY_HINT}
        </details>
      </section>
      <section>
        <h2>Everyone</h2>
        <ul class="plain">
          ${people.map(
            ({ id, name, status, isHost, username }) =>
              html`<li>
                ${name} ${username !== null && writeProfileLink(username)}
                <span class="muted">${isHost ? "host" : status}</span>
                ${
                  !isHost &&
                  status !== "removed" &&
                  html`<div class="actions">
                    ${writeAction("remove-person", { personId: id }, `Remove ${name}`, "danger")}
                  </div>`
                }
              </li>`,
          )}
        </ul>
      </section>
      <section>
        <h2>How long conversations are kept</h2>
        <p>
          A change applies to conversations that start after it. The others keep the length they
          started with.
        </p>
        <form method="post" action="/do/set-conversation-life">
          <label>
            Days after a conversation ends, ${LIMITS.minConversationLifeDays} to
            ${LIMITS.maxConversationLifeDays}
            <input
              name="days"
              type="number"
              min="${LIMITS.minConversationLifeDays}"
              max="${LIMITS.maxConversationLifeDays}"
              value="${lifeDays}"
              required
            />
          </label>
          <button>Save</button>
        </form>
      </section>
      <section>
        <h2>Off switch for everyone</h2>
        <p>
          ${
            isServerPaused
              ? "It is on. Nobody's Claude can send or start."
              : "Stops all sending and all wake-ups, for everyone, at once."
          }
        </p>
        ${
          isServerPaused
            ? writeAction("unpause-server", {}, "Turn the server back on")
            : writeAction("pause-server", {}, "Stop everything now", "danger")
        }
      </section>`,
    you,
  );
}

/**
 * What someone sees after they let Claude in, for as long as Claude leaves this tab alone.
 * @param {Person} person
 */
export const writeAllowedPage = (person) =>
  writePage(
    "You let Claude in",
    html`<section>
      <p>It worked. If this tab stays here, nothing is wrong.</p>
      <p>
        <strong>Next:</strong> go back to the setup page. If you still have it open, close this tab.
      </p>
      <p><a class="button" href="/setup">Go on with setup</a></p>
      <p class="muted">
        If Claude still shows Connect after a minute, reload its page. If it's still there, select
        Connect once more.
      </p>
    </section>`,
    person,
  );

const DOOR_WORDS = {
  chat: html`<p>
    It will be able to read your conversations, draft briefs for you to approve, and send messages
    inside the ones you approved.
  </p>`,
  background: html`<p>
    This is the <strong>background</strong> address. It lets a background Claude take its turn in
    one conversation at a time, and nothing else. Give it only to your background task.
  </p>`,
};

/**
 * Asks a signed-in person whether an app may use the server as them.
 * @param {import("@cloudflare/workers-oauth-provider").ConsentDescription} client
 * @param {{ handle: string, doorName: "chat" | "background", person: Person, hostName: string }} consent
 */
export const writeConsentPage = (client, { handle, doorName, person, hostName }) =>
  writePage(
    `Let ${client.clientName} in?`,
    html`<section>
        <p>
          ${
            client.clientDomain === undefined
              ? "This app's name is not verified."
              : html`Published by <strong>${client.clientDomain}</strong>.`
          }
          Access goes to <strong>${client.redirectHost}</strong>, as ${person.name}.
        </p>
        ${client.redirectIsLoopback && html`<p>This sends access to an app on your computer.</p>`}
        <p class="notice">
          Select Allow only if you just started connecting your own Claude. If someone sent you
          here, select Deny: it could let their Claude in as you.
        </p>
        ${DOOR_WORDS[doorName]}
        <form method="post" action="/authorize">
          <input type="hidden" name="handle" value="${handle}" />
          <div class="actions">
            <button name="decision" value="approve">Allow</button>
            <button class="quiet" name="decision" value="deny">Deny</button>
          </div>
        </form>
      </section>
      <section>
        <h2>Privacy and security</h2>
        ${writePrivacyReminder(hostName)}
      </section>`,
  );
