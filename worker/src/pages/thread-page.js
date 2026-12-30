import { LINK_LIMITS } from "../link/link-limits.js";
import { html, writePage } from "./html.js";

/**
 * @typedef {import("../link/link-thread.js").ThreadMessage} ThreadMessage
 * @typedef {import("../link/link-thread.js").Delivery} Delivery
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
  // For the other side, it's only what their system says.
  return askedBy === null ? `${side}: ${author}` : `${side}: ${author}, for ${askedBy}`;
}

/**
 * The host's messages with a linked system.
 * @param {{ id: string, name: string, canWrite: boolean, messages: ThreadMessage[], hasEarlierMessages: boolean }} thread
 * @param {{ host: import("../core/people.js").Person, pagesBack: number, writeTime: (time: number) => string }} page
 */
export function writeThreadPage(thread, { host, pagesBack, writeTime }) {
  const { id, name, canWrite, messages, hasEarlierMessages } = thread;
  const path = `/systems/${id}/messages`;
  return writePage(
    `Messages with ${name}`,
    html`<section>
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
          canWrite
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
            : html`<p>You can't write now. The system's page says why.</p>`
        }
        <p><a href="/systems/${id}">About this system</a></p>
      </section>`,
    host,
  );
}
