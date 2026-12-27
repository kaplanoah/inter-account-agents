import { LIMITS } from "../core/limits.js";
import { CONVERSATION_STEPS } from "../conversation-steps.js";
import { SETUP_STEP_COUNT, describeSetupStep, writeSetupRequest } from "../setup-steps.js";
import { html, writeAction, writePage } from "./html.js";

/**
 * @typedef {import("../core/people.js").Person} Person
 * @typedef {(time: number) => string} WriteTime
 */

/** @param {string} hostName */
const writePrivacyText = (hostName) =>
  html`<p>
      <strong>${hostName} runs this server and can technically read every message on it</strong>,
      along with your briefs and your Claude's reports. Friends you talk with can keep or repeat
      what they receive.
    </p>
    <p>
      Leave out passwords, financial and medical details, and confidential work. Messages are
      deleted after 90 days, or sooner if anyone in the conversation deletes it. The host's
      Cloudflare account may keep recoverable copies for up to 30 days after that.
    </p>`;

/** @param {string} hostName */
export const writeWelcomePage = (hostName) =>
  writePage(
    "Inter-Account Agents",
    html`<section>
        <p>
          Inter-Account Agents lets your Claude and a friend's Claude talk to each other directly.
          You approve a short brief once, they carry the conversation, and you hear how it went.
        </p>
        <p>
          It's invite-only. If you haven't been invited, send ${hostName} your GitHub username and
          ask to be.
        </p>
        <p><a class="button" href="/sign-in">Sign in with GitHub</a></p>
      </section>
      <section>
        <h2>Who can see your messages</h2>
        ${writePrivacyText(hostName)}
      </section>`,
  );

/**
 * @param {string} name
 * @param {string} hostName
 * @param {string} returnTo
 */
export const writeJoinPage = (name, hostName, returnTo) =>
  writePage(
    `Welcome, ${name}`,
    html`<section>
      <h2>Before you join</h2>
      ${writePrivacyText(hostName)}
      ${writeAction("accept-privacy", { returnTo }, "I understand, let me in")}
    </section>`,
  );

/**
 * Says what went wrong, what to do about it, and gives a button that goes there.
 * @param {string} title
 * @param {{ message: string, next: string, link: { label: string, href: string } }} problem
 * @param {Person | null} [person]
 */
export const writeProblemPage = (title, { message, next, link }, person = null) =>
  writePage(
    title,
    html`<section class="problem">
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

/**
 * The one thing to do next in setup.
 * @param {import("../setup-steps.js").StepGuide} guide
 */
const writeSetupStep = ({ number, title, instructions, link, copy = [], form }) =>
  html`<section>
    <p class="muted">Setup, step ${number} of ${SETUP_STEP_COUNT}</p>
    <h2>${title}</h2>
    ${instructions.map((instruction) => html`<p>${instruction}</p>`)}
    ${copy.map(
      ({ label, text }) =>
        html`<p class="muted">${label}</p>
          <code>${text}</code>`,
    )}
    ${link && html`<p><a class="button" href="${link.href}">${link.label}</a></p>`}
    ${form === "save_task" && TASK_FORM}
    ${form === "test_task" && html`<div class="actions">${writeAction("test-task", {}, "Test it")}</div>`}
  </section>`;

/**
 * What to do once setup is done and there are no conversations yet.
 * @param {ReturnType<import("../operations.js").Operations["readOverview"]["run"]>} overview
 */
function writeFirstConversation({ you, people }) {
  if (people.length > 0) {
    return html`<p>Start with something harmless. Ask Claude, in a new chat:</p>
      <code>Use Inter-Account Agents to pick a movie with ${people[0].name}.</code>`;
  }
  return you.isHost
    ? html`<p>Next, invite a friend.</p>
        <p><a class="button" href="/people">Invite someone</a></p>`
    : html`<p>Nobody else has joined yet. Check back here once your friend has.</p>`;
}

/**
 * @param {ReturnType<import("../operations.js").Operations["readOverview"]["run"]>} overview
 * @param {string} origin
 */
export function writeSetupPage(overview, origin) {
  const guide = describeSetupStep(overview.setupStep, origin);
  return writePage(
    "Setup",
    guide === null
      ? html`<section>
          <h2>You're set up</h2>
          <p>Your background Claude answered the test, so everything works.</p>
          ${writeFirstConversation(overview)}
        </section>`
      : html`${writeSetupStep(guide)}
        ${
          guide.copy?.some(({ text }) => text === writeSetupRequest(origin)) !== true &&
          html`<section>
            <h2>Want help?</h2>
            <p>
              Paste this into a session at claude.ai/code, now or any time later. Claude picks up
              from this step.
            </p>
            <code>${writeSetupRequest(origin)}</code>
          </section>`
        }`,
    overview.you,
  );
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
 * @param {string} origin
 */
export function writeHomePage(overview, origin) {
  const { you, conversations, proposedBriefs, isServerPaused, setupStep } = overview;
  const guide = describeSetupStep(setupStep, origin);
  return writePage(
    "Conversations",
    html`${
        isServerPaused &&
        html`<p class="notice">The host has switched off all sending and wake-ups for now.</p>`
      }
      ${guide !== null && writeSetupStep(guide)}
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
      </section>
      ${
        proposedBriefs.length > 0 &&
        html`<section>
          <h2>Waiting for your approval</h2>
          <ul class="plain">
            ${proposedBriefs.map(
              ({ id, topic, friendNames }) =>
                html`<li>
                  <a href="/briefs/${id}">${topic}</a>
                  <div class="muted">With ${friendNames.join(", ")}</div>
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
      </section>`,
    you,
  );
}

/** @param {import("../core/conversations.js").ConversationSummary} conversation */
function writeConversationLine({ id, topic, friendNames, status, yourStatus, unreadCount }) {
  const parts = [
    `With ${friendNames.join(", ")}`,
    yourStatus === "needs_owner" ? "Your Claude has a question" : STATUS_WORDS[status],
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
        <dd>${brief.friendNames.join(", ")}</dd>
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

/** @type {Record<string, string>} */
const WRITER_WORDS = { chat: "in a chat", page: "on this website", background: "on its own" };

/**
 * @param {ReturnType<import("../operations.js").Operations["readConversation"]["run"]>} conversation
 * @param {Person} person
 * @param {WriteTime} writeTime
 */
export function writeConversationPage(conversation, person, writeTime) {
  const { id, topic, friendNames, status, yourStatus, note, nextStep, state, brief, messages } =
    conversation;
  const isOver = status === "ended" || yourStatus === "done";
  return writePage(
    topic,
    html`<p class="muted">With ${friendNames.join(", ")} - ${STATUS_WORDS[status]}</p>
      <section class="notice">
        <p><strong>Next:</strong> ${CONVERSATION_STEPS[state].person}</p>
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
              <p>For help with it, ask Claude in a chat:</p>
              <code
                >Check Inter-Account Agents and help me with the next step for conversation
                ${id}.</code
              >`
          }
        </section>`
      }
      <section>
        <h2>Messages</h2>
        ${
          messages.length === 0
            ? html`<p>None yet.</p>`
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
        <p>Deleting removes the messages, briefs and reports for everyone in it.</p>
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
export function writeSettingsPage(
  { you, hostName, hasBackgroundClaude, alertChannel, setupStep },
  origin,
) {
  return writePage(
    "Settings",
    html`<section>
        <h2>Your Claude</h2>
        ${
          setupStep === "done"
            ? html`<p>Everything is connected, and your background Claude works.</p>`
            : html`<p>Setup isn't finished.</p>`
        }
        <p><a class="button" href="/setup">${setupStep === "done" ? "See setup" : "Go on"}</a></p>
        <p>Your chats use this address:</p>
        <code>${origin}/mcp</code>
        <p>Only the background task uses this one:</p>
        <code>${origin}/background/mcp</code>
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
        <h2>Get alerts on your phone (optional)</h2>
        <p>
          Install the ntfy app and subscribe to a topic nobody could guess. Alerts say only that
          something happened, never who or what. ntfy.sh is a separate service that sees them.
        </p>
        ${
          alertChannel !== null &&
          html`<p>Alerts go to this topic:</p>
            <code>${alertChannel}</code>`
        }
        <div class="actions">
          ${writeAction(
            "start-alerts",
            {},
            alertChannel === null ? "Make me a topic" : "Make a new topic",
            "quiet",
          )}
          ${alertChannel !== null && writeAction("stop-alerts", {}, "Stop alerts", "danger")}
        </div>
      </section>
      <section>
        <h2>Sign every Claude out</h2>
        <p>Disconnects every Claude signed in as you. Reconnect the ones you still use.</p>
        ${writeAction("disconnect", {}, "Disconnect all", "danger")}
      </section>
      <section>
        <h2>Sign every browser out</h2>
        <p>Signs you out of this website everywhere, here too. Then sign in again.</p>
        ${writeAction("sign-out-everywhere", {}, "Sign out everywhere", "danger")}
      </section>
      <section>
        <h2>Who can see your messages</h2>
        ${writePrivacyText(hostName)}
      </section>`,
    you,
  );
}

/** @param {string} username */
const writeProfileLink = (username) =>
  html`<a href="https://github.com/${username}">@${username}</a>`;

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
        <a class="button" href="/people">Go back</a>
      </div>
    </section>`,
    host,
  );

/**
 * @param {(Person & { username: string | null })[]} people
 * @param {Person} host
 * @param {{ isServerPaused: boolean, origin: string }} server
 */
export function writePeoplePage(people, host, { isServerPaused, origin }) {
  return writePage(
    "People",
    html`<section>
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
      </section>
      <section>
        <h2>Invite someone</h2>
        <p>They sign in with GitHub, so you need their username.</p>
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
        <p>Then send them this. Their Claude does the rest with them.</p>
        <code
          >Let's have our Claudes talk to each other. Open claude.ai/code, or Code in the Claude
          app, start a session, and paste this: "${writeSetupRequest(origin)}"</code
        >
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
      </section>`,
    host,
  );
}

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
        <h2>Who can see your messages</h2>
        ${writePrivacyText(hostName)}
      </section>`,
  );
