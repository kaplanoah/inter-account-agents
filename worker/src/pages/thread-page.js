import { LINK_LIMITS } from "../link/link-limits.js";
import { html, writeAction, writePage } from "./html.js";

/**
 * @typedef {import("../link/link-thread.js").ThreadMessage} ThreadMessage
 * @typedef {import("../link/link-thread.js").Delivery} Delivery
 * @typedef {import("../link/link-answering.js").Answering} Answering
 */

/** Why a message didn't arrive, in the server's own words and never the other system's. @type {Record<string, string>} */
const FAILURES = {
  EXPIRED: "it couldn't be delivered within a day",
  LINK_CHANGED: "the link was changed or ended first",
  NOT_ACCEPTED: "the other system doesn't know this link or key",
  DATED_AHEAD: "the two systems' clocks differ",
  TERMS_CHANGED: "the other system has another version of the terms",
  WRONG_THREAD: "the other system doesn't know this conversation",
  NOT_ALLOWED: "the other system doesn't allow this kind of message",
  TEXT_REFUSED: "the other system refused the text",
};

/** Where to put right what stops the host from writing. @param {import("../link/link-steps.js").WritingStop} stop @param {string} id */
function describeStop(stop, id) {
  if (stop === "server_switch") {
    return html`You can't write while the server is switched off.
      <a href="/people">Turn it back on under People</a>.`;
  }
  if (stop === "own_switch") {
    return html`You can't write while your off switch is on.
      <a href="/conversations">Turn it off under Conversations</a>.`;
  }
  return html`You can't write now. <a href="/systems/${id}">The system's page</a> says why.`;
}

/** @param {Delivery} delivery */
function describeDelivery({ status, reason }) {
  if (status === "sent") return "delivered";
  if (status === "waiting") return "not delivered yet";
  return `not delivered: ${FAILURES[reason ?? ""] ?? "the other system refused it"}`;
}

/**
 * @param {ThreadMessage} message
 * @param {string} systemName
 */
function describeWriter({ isFromYou, author, askedBy }, systemName) {
  const side = isFromYou ? "Your side" : systemName;
  if (author === null) return side;
  // Names from the other side are only what their system says. The quotes keep them apart from the
  // server's own words after them.
  const names = askedBy === null ? `“${author}”` : `“${author}”, for “${askedBy}”`;
  return `${side}: ${names}`;
}

/** @type {Partial<Record<Answering["is"], ReturnType<typeof html>>>} */
const PROBLEMS = {
  no_task: html`It can't yet, because you have no background Claude.
    <a href="/setup">Continue setup</a>.`,
  unlocked: html`It has stopped, because its other tools aren't locked.
    <a href="/setup">Fix that in setup</a>.`,
  no_instructions_read: html`It waits, because your Instructions can't be read.
    <a href="/instructions">Look at your Instructions</a>.`,
  resting: html`It waits a while, because Claude didn't let it start or it broke off. Most likely
  your plan has run out of usage. It goes on by itself.`,
  broken: html`It couldn't be started. The server tries again later.
    <a href="/setup">Check your background Claude in setup</a>.`,
};

/**
 * Whether the host's Claude answers, and what that means.
 * @param {string} id
 * @param {string} name
 * @param {Answering} answering
 * @param {boolean} canTurnOn
 */
function writeAnsweringPart(id, name, { is, hasInstructions }, canTurnOn) {
  const instructions = hasInstructions
    ? html`<p>It follows <a href="/instructions">your Instructions</a>.</p>`
    : html`<p>
        You have no Instructions, so it's told to share nothing without asking you.
        <a href="/instructions">Write your Instructions</a>.
      </p>`;
  if (is === "off") {
    return html`<h2>Let your Claude answer</h2>
      <p>
        Your background Claude can answer ${name} for you. Anyone who writes through that system can
        then start it, which uses your Claude plan. It starts at most ${LINK_LIMITS.startsPerHour}
        times an hour and ${LINK_LIMITS.startsPerDay} times a day.
      </p>
      ${instructions}
      ${canTurnOn && writeAction("let-claude-answer", { linkId: id }, "Let my Claude answer")}`;
  }
  return html`<h2>Your Claude answers ${name}</h2>
    ${PROBLEMS[is] !== undefined && html`<p class="notice">${PROBLEMS[is]}</p>`}
    ${
      is === "needs_owner" &&
      html`<p class="notice">
          It has stopped, because it started ${LINK_LIMITS.startsAlone} times since you last wrote
          here. Look at the messages. If there are no answers from it, it couldn't start.
        </p>
        ${writeAction("let-claude-answer", { linkId: id }, "Let my Claude go on")}`
    }
    ${instructions}
    <p>
      It answers only what comes in after you turned it on, and nothing from before your last
      message.
    </p>
    ${writeAction("stop-answering", { linkId: id }, "Stop my Claude", "quiet")}`;
}

/**
 * What the host's Claude last told them. It wrote that after reading the other side's words.
 * @param {NonNullable<import("../link/link-reports.js").Report & { madeAt: number }>} report
 * @param {(time: number) => string} writeTime
 */
const writeReport = ({ question, note, nextStep, madeAt }, writeTime) =>
  html`<section>
    <h2>${question === null ? "Your Claude's report" : "Your Claude asks"}</h2>
    <p class="muted">${writeTime(madeAt)}</p>
    ${question !== null && html`<p class="words"><strong>${question}</strong></p>`}
    <p class="words">${note}</p>
    ${
      nextStep !== "" &&
      html`<h3>What your Claude suggests you do</h3>
        <p class="words">${nextStep}</p>`
    }
    <p class="muted">
      It wrote this after reading the other side's messages. Decide for yourself whether to do it,
      and don't paste it to a Claude. To answer the other side, write a message below.
    </p>
  </section>`;

/**
 * The host's messages with a linked system.
 * @param {{ id: string, name: string, writingStop: import("../link/link-steps.js").WritingStop | null, answering: Answering, report: (import("../link/link-reports.js").Report & { madeAt: number }) | null, messages: ThreadMessage[], hasEarlierMessages: boolean }} thread
 * @param {{ host: import("../core/people.js").Person, pagesBack: number, writeTime: (time: number) => string }} page
 */
export function writeThreadPage(thread, { host, pagesBack, writeTime }) {
  const { id, name, writingStop, answering, report, messages, hasEarlierMessages } = thread;
  const path = `/systems/${id}/messages`;
  return writePage(
    `Messages with ${name}`,
    html`${report !== null && writeReport(report, writeTime)}
      <section>
        ${
          hasEarlierMessages &&
          html`<p><a href="${path}?back=${pagesBack + 1}">Show earlier messages</a></p>`
        }
        ${
          messages.length === 0
            ? html`<p>There are none${pagesBack > 0 && " this far back"}.</p>`
            : html`<ul class="plain">
                ${messages.map(
                  (message) =>
                    html`<li>
                      <div class="muted">
                        ${describeWriter(message, name)},
                        ${writeTime(message.storedAt)}${
                          message.isQuestion && ", wants an answer"
                        }${message.delivery !== null && `, ${describeDelivery(message.delivery)}`}
                      </div>
                      <p class="words">${message.text}</p>
                    </li>`,
                )}
              </ul>`
        }
        ${pagesBack > 0 && html`<p><a href="${path}">Show the newest messages</a></p>`}
      </section>
      <section>
        ${
          writingStop === null
            ? html`<h2>Write a message</h2>
                <form method="post" action="/do/write-to-system">
                  <input type="hidden" name="linkId" value="${id}" />
                  <label>
                    Your message
                    <textarea name="text" maxlength="${LINK_LIMITS.textLength}" required></textarea>
                  </label>
                  <label>
                    What it is
                    <select name="kind">
                      <option value="say">Something to say</option>
                      <option value="ask">A question that needs an answer</option>
                    </select>
                  </label>
                  <button>Send message</button>
                </form>
                <p class="muted">
                  It goes to the other system with your name and GitHub account number.
                </p>`
            : html`<p>${describeStop(writingStop, id)}</p>`
        }
      </section>
      <section>
        ${writeAnsweringPart(id, name, answering, writingStop === null)}
        <p><a href="/systems/${id}">About this system</a></p>
      </section>`,
    host,
  );
}
