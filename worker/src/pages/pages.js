import { CONNECTOR_PICTURE } from "./connector-picture.js";
import {
  ACTION_KINDS,
  writeActionLink,
  writeActionRequest,
  writeActionTime,
} from "../action-words.js";
import { BACKGROUND_CONNECTOR, CHAT_CONNECTOR } from "../connector-names.js";
import { LIMITS } from "../core/limits.js";
import {
  CONVERSATION_STEPS,
  describeConversationStart,
  describeNames,
  writeFirstRequest,
} from "../conversation-steps.js";
import { FIRE_URL } from "../delivery.js";
import { describeHostAccess } from "../host-access.js";
import {
  CONNECTORS_INTRODUCTION,
  CONNECTORS_PATH,
  CONTINUE_SETUP,
  SETUP_STEP_COUNT,
  TEST_TASK_AGAIN,
  describeSetupStep,
  describeTaskConnection,
  findStepPath,
  guideSetupRequest,
  hasClicks,
  isGuided,
  nameSetupButton,
  nameTestButton,
  needsTask,
  writeSetupRequest,
} from "../setup-steps.js";
import { linkToFile } from "../repository.js";
import { writeSessionLink } from "../session-link.js";
import { writeNewTabLink } from "./new-tab-link.js";
import { writeCopyText } from "./copy-text.js";
import { AGENT_CHECK_ID } from "./front-page.js";
import { html, writeAction, writePage } from "./html.js";
import { writeJoinLinks, writeJoinRequests } from "./join-pages.js";
import { writeMarkedText } from "./marked-text.js";
import { writeProfileLink } from "./profile-link.js";

/**
 * @typedef {import("../core/people.js").Person} Person
 * @typedef {import("../setup-steps.js").Site} Site
 * @typedef {(time: number) => string} WriteTime
 *
 * How someone looks at the setup page. `isIntroducing` when it explains both connectors, `isWaiting` when the step ends somewhere else, and
 * `isChecking` when the page then loads again by itself. The rest is what its address asks for.
 * @typedef {{ isIntroducing: boolean, isWaiting: boolean, isChecking: boolean, isByHand: boolean, isStuck: boolean, task: string | null }} SetupView
 */

/** @param {{ hostName: string, lifeDays: number }} server */
const writePrivacyText = ({ hostName, lifeDays }) =>
  html`<p>
      ${describeHostAccess(hostName)}, including your messages, briefs, and reports. It is encrypted
      on the way and where it's stored, which keeps others out, but not ${hostName}. The person you
      talk with can keep what you send.
    </p>
    <p>
      Leave out passwords, financial and medical details, and confidential work. A conversation
      started now is deleted ${lifeDays} days after it ends, or when you or the other person deletes
      it. A deleted conversation can't be recovered from the server.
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

/**
 * @param {Person} person
 * @param {{ hostName: string, lifeDays: number }} server
 * @param {string} returnTo
 */
export const writeJoinPage = (person, server, returnTo) =>
  writePage(
    `Before you join, ${person.name}`,
    html`<section>
      <h2>Who can see the content you share</h2>
      ${writePrivacyText(server)}
      <p>
        Your background Claude talks with someone else's Claude on its own, inside a brief you
        approve first. The nature of LLM prompts means there's a risk it could be tricked into
        sharing anything in that brief, or in your replies to its questions, so put in only what the
        other person may know. It uses your Claude plan, and you can stop it at any time.
      </p>
      <p>
        More about <a href="/privacy">privacy</a> and <a href="/security">security</a>. You can also
        <a href="/#${AGENT_CHECK_ID}">ask your Claude to do an independent security evaluation</a>.
      </p>
      ${writeAction("accept-privacy", { returnTo }, "I understand")}
    </section>`,
    person,
    { current: "/setup" },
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

const FIRE_URL_FIELD = html`<label>
  Fire URL
  <input
    name="fireUrl"
    type="url"
    pattern="${FIRE_URL.source}"
    title="It starts with https://api.anthropic.com/v1/claude_code/routines/ and ends with /fire."
    autocomplete="off"
    required
  />
</label>`;

/** @param {string | null} [fireUrl] Null when they have to copy it from the task. */
const writeTaskForm = (fireUrl = null) =>
  html`<form method="post" action="/do/save-wake-settings">
    ${fireUrl === null ? FIRE_URL_FIELD : html`<input type="hidden" name="fireUrl" value="${fireUrl}" />`}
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
    ${writeCopyText("Or copy this message and paste it into Claude", text)}`;

/** @param {string} text */
const makeSessionRequest = (text) => ({
  text,
  link: { label: "Open Claude with this message", href: writeSessionLink(text) },
});

/** @param {string[]} steps */
const writeSteps = (steps) =>
  html`<ol>
    ${steps.map((step) => html`<li>${writeMarkedText(step)}</li>`)}
  </ol>`;

/** @param {import("../setup-steps.js").Link[]} links The first one is the main button. */
const writeButtons = (links) =>
  html`<div class="actions">
    ${links.map(({ label, href }, index) =>
      writeNewTabLink(href, label, index === 0 ? "button" : "button quiet"),
    )}
  </div>`;

/**
 * The part of a step that only this page can do.
 * @param {import("../setup-steps.js").Here} here
 */
const writeHere = (here) =>
  html`${here.title && html`<h2>${here.title}</h2>`} ${here.text && html`<p>${here.text}</p>`}
  ${
    here.form === "save_task"
      ? writeTaskForm()
      : html`<div class="actions">${writeAction("test-task", {}, here.button)}</div>`
  }`;

/** @param {{ isChecking: boolean, stepPath: string }} page */
const writeCheckingNote = ({ isChecking, stepPath }) =>
  html`<p class="muted">
    ${
      isChecking
        ? "This page checks every few seconds, and moves on by itself."
        : "This page has stopped checking whether you've done it."
    }
    <a href="${isChecking ? "/setup?check=off" : stepPath}"
      >${isChecking ? "Stop checking" : "Check again"}</a
    >
  </p>`;

/** For someone past the first step, who would otherwise not find it. */
const CONNECTORS_LINK = html`<p>
  <a href="${CONNECTORS_PATH}">${CONNECTORS_INTRODUCTION.link}</a>
</p>`;

/**
 * What the two connectors are for: before someone adds the first, or again later.
 * @param {import("../core/setup.js").SetupStep} setupStep
 * @param {Site} site
 */
const writeConnectorsIntroduction = (setupStep, { release }) => {
  const { instructions, chat, background, limits, button } = CONNECTORS_INTRODUCTION;
  const isFirst = setupStep === "connect_chat";
  return html`<section>
    ${writeParagraphs(instructions)}
    <div class="key">
      ${[chat, background].map(
        ({ name, text }, index) =>
          html`<span>${index + 1}</span>
            <p><strong>${name}</strong> ${text}</p>`,
      )}
    </div>
    ${CONNECTOR_PICTURE}
    <p>${limits}</p>
    <p>
      ${writeNewTabLink(linkToFile("docs/how-it-works.md", release), "More details on how it works")}
    </p>
    <p>
      <a class="button" href="${findStepPath(setupStep)}"
        >${isFirst ? button : nameSetupButton(setupStep)}</a
      >
    </p>
  </section>`;
};

/**
 * A step that is a few clicks in Claude, which start from a button here.
 * @param {import("../setup-steps.js").StepGuide & { clicks: import("../setup-steps.js").Clicks }} guide
 * @param {{ isChecking: boolean, stepPath: string }} page
 */
const writeClicksStep = ({ instructions, clicks, here }, page) =>
  html`<section>
      ${writeParagraphs(instructions)} ${writeSteps(clicks.steps)} ${writeButtons([clicks.link])}
      ${here === undefined && writeCheckingNote(page)}
    </section>
    ${here && html`<section>${writeHere(here)}</section>`}
    <section>
      <h2>Stuck?</h2>
      <p><a class="button quiet" href="/setup?help=on">Show me what to try</a></p>
    </section>`;

/**
 * What to try when those clicks didn't work. It never loads again by itself, so nothing moves while
 * someone reads it.
 * @param {import("../setup-steps.js").StepGuide & { clicks: import("../setup-steps.js").Clicks }} guide
 * @param {Site} site
 * @param {string} stepPath
 */
const writeClicksHelp = (guide, site, stepPath) =>
  html`<section>
      ${writeParagraphs(guide.clicks.help)}
      ${guide.clicks.copy.map(({ label, text }) => writeCopyText(label, text))}
      <div class="actions">
        ${writeNewTabLink("https://claude.ai/customize/connectors", "Open my connectors", "button")}
        <a class="button quiet" href="${stepPath}">Back to the step</a>
      </div>
    </section>
    <section>
      <h2>Want Claude's help?</h2>
      ${writeClaudeRequest(guideSetupRequest(site, guide, []), "button quiet")}
    </section>`;

/**
 * A step that Claude does most of, or that someone does by hand.
 * @param {import("../setup-steps.js").GuidedStep} guide
 * @param {{ isByHand: boolean }} page
 */
function writeGuidedStep({ instructions, claude, byHand, here, afterClaude }, { isByHand }) {
  if (isByHand) {
    return html`<section>
        ${writeParagraphs(instructions)} ${writeSteps(byHand.steps)} ${writeButtons(byHand.links)}
      </section>
      ${here && html`<section>${writeHere(here)}</section>`}
      <section>
        <a class="button quiet" href="/setup">Use Claude instead</a>
      </section>`;
  }
  return html`<section>
      ${writeParagraphs([...instructions, ...claude.about])} ${writeClaudeRequest(claude, "button")}
    </section>
    ${
      afterClaude
        ? html`<section>
            <h2>${afterClaude.title}</h2>
            <p>${afterClaude.text}</p>
            <p>
              <a class="button quiet" href="${afterClaude.link.href}">${afterClaude.link.label}</a>
            </p>
          </section>`
        : here && html`<section>${writeHere(here)}</section>`
    }
    <section>
      <a class="button quiet" href="/setup?by=hand">Show manual steps</a>
    </section>`;
}

/**
 * Where someone connects the task that Claude made for them.
 * @param {string} task What the page's address says about the task.
 */
function writeTaskConnection(task) {
  const { instructions, steps, link, fireUrl } = describeTaskConnection(task);
  return html`<section>
      ${writeParagraphs(instructions)} ${writeSteps(steps)} ${writeButtons([link])}
      ${writeTaskForm(fireUrl)}
    </section>
    <section>
      <h2>Stuck?</h2>
      <p>
        Ask Claude in the session that made the task. If there is no task yet, let Claude make it
        first.
      </p>
      <p><a class="button quiet" href="/setup">Back to making the task</a></p>
    </section>`;
}

/**
 * Where someone is in setup, for the page of their conversations. The setup page has the rest.
 * @param {import("../setup-steps.js").StepGuide} guide
 * @param {import("../core/setup.js").SetupStep} setupStep
 */
const writeSetupStep = (guide, setupStep) =>
  html`<section>
    ${writeProgress(guide.number)}
    <h2>${guide.title}</h2>
    <p><a class="button" href="/setup">${nameSetupButton(setupStep)}</a></p>
  </section>`;

/**
 * How to start a conversation, for someone whose setup is done and who hasn't had one yet. A host
 * who is alone here sees what comes after the invitation, too.
 * @param {ReturnType<import("../operations.js").Operations["readOverview"]["run"]>} overview
 */
function writeFirstConversation({ you, people }) {
  const [friend] = people;
  if (friend === undefined) {
    return html`${
        you.isHost &&
        html`<section>
          <h2>Invite someone</h2>
          <p>
            You can start a conversation once someone has joined, and you have let them in on
            People.
          </p>
          <p><a class="button" href="/people">Invite someone</a></p>
        </section>`
      }
      <section>
        <h2>Then start a conversation</h2>
        ${writeSteps(describeConversationStart(null))}
        <p class="muted">${describeNames(you.isHost)}</p>
      </section>`;
  }
  return html`<section>
    <h2>Start a conversation</h2>
    <p>Begin with something harmless, like picking a movie.</p>
    ${writeSteps(describeConversationStart(friend.name))}
    ${writeClaudeRequest(makeSessionRequest(writeFirstRequest(friend.name)), "button")}
    <p class="muted">${describeNames(you.isHost)}</p>
  </section>`;
}

/**
 * @param {ReturnType<import("../operations.js").Operations["readOverview"]["run"]>} overview
 * @param {{ site: Site, writeTime: WriteTime } & SetupView} page
 */
export function writeSetupPage(overview, { site, writeTime, ...view }) {
  const { setupStep, you } = overview;
  const guide = describeSetupStep(setupStep, site);
  if (view.isIntroducing) {
    const { title, titleLater } = CONNECTORS_INTRODUCTION;
    return writePage(
      setupStep === "connect_chat" ? title : titleLater,
      writeConnectorsIntroduction(setupStep, site),
      you,
      { ...(guide !== null && { above: writeProgress(guide.number) }), current: "/setup" },
    );
  }
  if (guide === null) {
    return writePage(
      "You're set up",
      html`${writeHold(overview.hold, writeTime)}
        <section>
          <p>Everything is connected, and your background Claude has answered.</p>
          ${CONNECTORS_LINK}
          ${
            overview.conversations.length > 0 &&
            html`<p><a class="button" href="/conversations">See your conversations</a></p>`
          }
        </section>
        ${overview.conversations.length === 0 && writeFirstConversation(overview)}
        <section>
          <h2>Hear from it on your phone</h2>
          <p>
            Install the Claude app, sign in with the same Claude account, and allow notifications.
            To see what is waiting at any time, tell Claude: Check Inter-Account Agents.
          </p>
        </section>`,
      you,
      { current: "/setup" },
    );
  }
  const above = html`${writeProgress(guide.number)} ${CONNECTORS_LINK}`;
  if (view.task !== null && needsTask(setupStep)) {
    const { title } = describeTaskConnection(view.task);
    return writePage(title, writeTaskConnection(view.task), you, { above, current: "/setup" });
  }
  const stepPath = findStepPath(setupStep);
  const step = writeStep(guide, site, { ...view, stepPath });
  return writePage(guide.title, step, you, { above, current: "/setup" });
}

/**
 * @param {import("../setup-steps.js").StepGuide} guide
 * @param {Site} site
 * @param {SetupView & { stepPath: string }} view
 */
function writeStep(guide, site, { isChecking, isByHand, isStuck, isWaiting, stepPath }) {
  if (hasClicks(guide)) {
    return isStuck
      ? writeClicksHelp(guide, site, stepPath)
      : writeClicksStep(guide, { isChecking, stepPath });
  }
  if (isGuided(guide)) return writeGuidedStep(guide, { isByHand });
  return html`<section>
      ${writeParagraphs(guide.instructions)}
      ${isWaiting ? writeCheckingNote({ isChecking, stepPath }) : guide.here && writeHere(guide.here)}
    </section>
    ${isWaiting && guide.here && html`<section>${writeHere(guide.here)}</section>`}
    <section>
      <h2>Want help?</h2>
      ${writeClaudeRequest(guideSetupRequest(site, guide, []), "button quiet")}
    </section>`;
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
            <div class="actions">${writeAction("test-task", {}, TEST_TASK_AGAIN, "quiet")}</div>`
    }
    <p>
      <strong>Next:</strong> nothing, if you can wait. It goes on by itself at
      ${writeTime(hold.until)}. Until then, you can write to the other person yourself.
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
export function writeConversationListPage(overview, site, writeTime) {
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
      ${guide !== null && writeSetupStep(guide, setupStep)}
      ${guide === null && writeHold(hold, writeTime)}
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
      ${
        conversations.length === 0 && guide === null
          ? writeFirstConversation(overview)
          : html`<section>
              <h2>All conversations</h2>
              ${
                conversations.length === 0
                  ? html`<p>None yet. Finish setup first.</p>`
                  : html`<ul class="plain">
                      ${conversations.map(writeConversationLine)}
                    </ul>`
              }
            </section>`
      }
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
    { current: "/conversations" },
  );
}

/** @type {Partial<Record<import("../core/conversation-state.js").ConversationState, string>>} */
const CONVERSATION_LINE_WORDS = {
  question: "Your Claude has a question",
  action_waiting: "Ready to add",
  resting: "Your Claude has stopped for now",
  daily_limit: "Your Claude has stopped for now",
  friend_resting: "The other person's Claude has stopped for now",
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
function writeActionStep({ id, kind, status, isExpired, changedAt }) {
  const { noun } = ACTION_KINDS[kind];
  const approval = { actionId: id, seenAt: String(changedAt) };
  const approveAgain = writeAction("approve-action", approval, "Approve again");
  const didIt = writeAction("finish-action", { actionId: id }, `I added the ${noun}`, "quiet");
  const decline = writeAction("decline-action", { actionId: id }, `Don't add the ${noun}`, "quiet");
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
        Your background Claude suggests this after talking with the other person's. Check the day
        and time. Nothing is added until you approve.
      </p>
      <div class="actions">${writeAction("approve-action", approval, "Approve")} ${decline}</div>`;
  }
  if (status === "approved") {
    return html`<p>
        <strong>Approved. One step left:</strong> open Claude and send the message that's filled in.
        Your own Claude then adds it.
      </p>
      <p>The session needs your ${CHAT_CONNECTOR} and calendar connectors on.</p>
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
    question,
    note,
    nextStep,
    state,
    resumesAt,
    openActionId,
    brief,
    claimedAnswers,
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
          html`<p><a class="button" href="/actions/${openActionId}">See the suggestion</a></p>`
        }
        ${
          state === "invitation" &&
          writeClaudeRequest(
            makeSessionRequest(
              `Use ${CHAT_CONNECTOR} to help me answer the invitation to conversation ${id}.`,
            ),
            "button",
          )
        }
        ${state === "setup_needed" && html`<p><a class="button" href="/setup">${CONTINUE_SETUP}</a></p>`}
      </section>
      ${
        note !== "" &&
        html`<section>
          <h2>${yourStatus === "needs_owner" ? "Your Claude asks" : "Your Claude's report"}</h2>
          ${
            question !== null &&
            html`<p class="words"><strong>${question.text}</strong></p>
              ${
                !question.canReplyThere &&
                html`<p>
                  The chat that notified you can't take the answer anymore. The other two ways still
                  work.
                </p>`
              }`
          }
          <p class="words">${note}</p>
          ${
            nextStep !== "" &&
            html`<h2>What your Claude suggests you do</h2>
              <p class="words">${nextStep}</p>
              <p class="muted">
                Your background Claude wrote this after reading the other person's messages. Decide
                for yourself whether to do it, and don't paste it to a Claude.
              </p>
              ${writeCopyText(
                "For help with it, copy this message and paste it into Claude",
                `Check Inter-Account Agents and help me with the next step for conversation ${id}.`,
              )}`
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
        claimedAnswers.length > 0 &&
        html`<section>
          <h2>What you answered</h2>
          <p>
            Your background Claude reported these. If you didn't write one of them, turn on your off
            switch under Conversations.
          </p>
          <ul class="plain">
            ${claimedAnswers.map(
              ({ question: asked, text, answeredAt }) =>
                html`<li>
                  <div class="muted">${writeTime(answeredAt)}</div>
                  <p class="words">${asked}</p>
                  <p class="words">Your Claude says you answered: ${text}</p>
                </li>`,
            )}
          </ul>
        </section>`
      }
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
          ${!isOver && writeAction("stop-conversation", { conversationId: id }, "End conversation", "quiet")}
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
            >${nameSetupButton(setupStep)}</a
          >
        </p>
        ${writeCopyText("Address for your chats", `${origin}/mcp`)}
        ${writeCopyText("Address for the background task only", `${origin}/background/mcp`)}
      </section>
      ${
        hasBackgroundClaude &&
        html`<section>
            <h2>Test the background task</h2>
            <p>Starts it once, with no message. The setup page shows the result.</p>
            <div class="actions">
              ${writeAction("test-task", {}, nameTestButton(setupStep), "quiet")}
            </div>
          </section>
          <section>
            <h2>Replace the background task's Fire URL and token</h2>
            ${writeTaskForm()}
          </section>
          <section>
            <h2>Remove the background task</h2>
            <p>The server forgets its token and can't start it any more.</p>
            ${writeAction("forget-wake-settings", {}, "Remove background Claude", "danger")}
          </section>`
      }
      <section>
        <h2>Hear from your Claude on your phone</h2>
        <p>
          Your background Claude can notify you through the Claude app when it finishes or has a
          question, and when someone invites you. You can answer the question in the chat that
          opens. Install the app, sign in with the same Claude account, and allow notifications.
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
    { current: "/settings" },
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
        <strong>Next:</strong> in Claude, delete the ${CHAT_CONNECTOR} and ${BACKGROUND_CONNECTOR}
        connectors, and the background task, so you don't end up with two of each. This page can't
        do that for you.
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
      <p>Open it and check that it's the right person's. Whoever owns it can join as ${name}.</p>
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
        <h2>Invite someone</h2>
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
              What everyone here calls them, and the name you use with Claude
              <input name="name" maxlength="${LIMITS.nameLength}" autocomplete="off" required />
            </label>
            <button>Find person</button>
          </form>
          <p>Then send them the message below. Their Claude does the rest with them.</p>
          ${writeCopyText(
            "Copy this message and send it to the person you're inviting",
            `Let's have our Claudes talk to each other. Open claude.ai/code, or Code in the Claude app, start a session, and paste this: "${writeSetupRequest(site)}"`,
          )}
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
                  status === "invited" &&
                  html`<div class="muted">
                    You said yes, and they haven't joined yet. If they've closed the page, tell them
                    to sign in at ${site.origin}
                  </div>`
                }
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
    { current: "/people" },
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
      <p><a class="button" href="/setup">${CONTINUE_SETUP}</a></p>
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
    inside the ones you approved. It can also fetch an event or reminder you approved, end a
    conversation, and turn on your off switch.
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
    person,
  );
