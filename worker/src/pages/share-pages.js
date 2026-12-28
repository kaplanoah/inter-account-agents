import { LIMITS } from "../core/limits.js";
import { writeCopyText } from "./copy-text.js";
import { html, writeAction, writePage } from "./html.js";

/**
 * @typedef {import("../core/people.js").Person} Person
 * @typedef {ReturnType<import("../operations.js").Operations["readRequest"]["run"]>} ShareRequest
 */

/** @param {string[]} names */
const listNames = (names) => names.join(", ");

// About how many characters fit on one line of the box on a wide page.
const LINE_LENGTH = 70;
const MAX_ROWS = 40;

/**
 * Enough rows to show a whole text, because people should read all of what they approve.
 * @param {string} text
 */
const countRows = (text) =>
  Math.min(
    MAX_ROWS,
    1 +
      text.split("\n").reduce((rows, line) => rows + 1 + Math.floor(line.length / LINE_LENGTH), 0),
  );

/** @param {ShareRequest} request */
const writeAbout = ({ friendNames, topic, ask, wanted, draft }) =>
  html`<dl>
    <dt>With</dt>
    <dd>${listNames(friendNames)}</dd>
    <dt>Conversation</dt>
    <dd>${topic}</dd>
    ${
      ask !== "" &&
      html`<dt>Your background Claude asks for</dt>
        <dd>${ask}</dd>`
    }
    ${
      draft !== null &&
      wanted !== "" &&
      html`<dt>You asked the chat for</dt>
        <dd>${wanted}</dd>`
    }
  </dl>`;

/**
 * The box where someone reads, and can change, exactly what they are about to share.
 * @param {{ name: string, question: string, text: string, isRequired: boolean }} box
 */
export const writeShareBox = ({ name, question, text, isRequired }) =>
  html`<label>
    ${question}
    <textarea
      name="${name}"
      rows="${countRows(text)}"
      maxlength="${LIMITS.shareLength}"
      ${isRequired && "required"}
    >
${text}</textarea>
  </label>`;

/**
 * @param {ShareRequest} request
 * @param {{ id: string, text: string }} draft
 */
const writeDecision = ({ friendNames }, draft) => {
  const names = listNames(friendNames);
  return html`<section>
    <h2>Read this before you share</h2>
    <p>
      One of your chats wrote it. Your background Claude may tell ${names} all of it, in this
      conversation. What ${names} has been told can't be taken back.
    </p>
    <form method="post" action="/do/approve-share">
      <input type="hidden" name="shareId" value="${draft.id}" />
      ${writeShareBox({
        name: "text",
        question: `What ${names} may be told. You can change it here.`,
        text: draft.text,
        isRequired: true,
      })}
      <button>Share with ${names}</button>
    </form>
    <div class="actions">
      ${writeAction("discard-share", { shareId: draft.id }, "Don't share this text", "quiet")}
    </div>
  </section>`;
};

/** @param {ShareRequest} request */
const writeWaysToAnswer = ({ id, ask, wanted, friendNames }) =>
  html`<section>
      <h2>Have a chat write it</h2>
      <p>
        You choose the chat${ask !== "" && ", so pick one that knows about this"}. It shows you a
        draft first, and nothing is shared until you approve the exact text here.
      </p>
      <form method="post" action="/do/make-share-code">
        <input type="hidden" name="requestId" value="${id}" />
        <label>
          ${
            ask === ""
              ? "What should it share? Only your chat sees this. You can leave it empty."
              : "Anything to add, or to leave out? Only your chat sees this, beside what your background Claude asks for. You can leave it empty."
          }
          <textarea name="wanted" maxlength="${LIMITS.shareWantedLength}">${wanted}</textarea>
        </label>
        <button>Make a message for the chat</button>
      </form>
    </section>
    <section>
      <h2>Or write it yourself</h2>
      <form method="post" action="/do/answer-request">
        <input type="hidden" name="requestId" value="${id}" />
        <label>
          What ${listNames(friendNames)} may be told
          <textarea name="text" maxlength="${LIMITS.shareLength}" required></textarea>
        </label>
        <button>Share this text</button>
      </form>
    </section>`;

/**
 * Where someone decides what their background Claude may tell. It has no text to copy, so it runs no
 * script.
 * @param {ShareRequest} request
 * @param {Person} person
 */
export function writeRequestPage(request, person) {
  const { id, conversationId, friendNames, draft, ask } = request;
  const names = listNames(friendNames);
  const question =
    ask === "" ? `Share something with ${names}` : `Your Claude needs something for ${names}`;
  return writePage(
    draft === null ? question : `Share this with ${names}?`,
    html`<section>${writeAbout(request)}</section>
      ${draft === null ? writeWaysToAnswer(request) : writeDecision(request, draft)}
      <section>
        ${
          ask !== "" &&
          html`<p>
            Your background Claude wrote that request after reading what ${names} sent. If you share
            nothing, it tells ${names} that it can't help with that, without saying why.
          </p>`
        }
        <p><a href="/conversations/${conversationId}">Back to the conversation</a></p>
        ${writeAction("decline-request", { requestId: id }, "Share nothing", "quiet")}
      </section>`,
    person,
  );
}

/**
 * Shows a code once. It has a page of its own, because the script that copies text never runs on a
 * page that shares something.
 * @param {{ code: string, backTo: string }} made
 * @param {Person} person
 */
export const writeShareCodePage = ({ code, backTo }, person) =>
  writePage(
    "Give this message to your chat",
    html`<section>
      <ol>
        <li>
          Open the Claude chat or project that knows about it. Its
          <strong>Inter-Account Agents</strong> connector has to be on.
        </li>
        <li>Paste this message there, and send it.</li>
        <li>Read what the chat would share, and tell it what to change.</li>
        <li>Once you say yes there, it gives you a link back here, where you decide.</li>
      </ol>
      ${writeCopyText(
        "Copy this message and paste it into that chat",
        `Use Inter-Account Agents to answer request ${code}. Show me what you'd share first.`,
      )}
      <p class="muted">
        It works once, for a day, and this page shows it only once. If you lose it, make a new one.
      </p>
      <p><a class="button quiet" href="${backTo}">Go back</a></p>
    </section>`,
    person,
  );

/** @param {ReturnType<import("../operations.js").Operations["readOverview"]["run"]>["waitingShares"]} requests */
export const writeWaitingShares = (requests) =>
  requests.length > 0 &&
  html`<section>
    <h2>Text to share, waiting for you</h2>
    <ul class="plain">
      ${requests.map(
        ({ id, topic, friendNames }) =>
          html`<li>
            <a href="/requests/${id}">${topic}</a>
            <div class="muted">With ${listNames(friendNames)}</div>
            <div class="actions"><a class="button" href="/requests/${id}">Read the text</a></div>
          </li>`,
      )}
    </ul>
  </section>`;

/**
 * What someone has shared from their chats, and the way to share more.
 * @param {{ id: string, friendNames: string[], sharedNotes: import("../core/shares.js").SharedNote[] }} conversation
 * @param {{ canShare: boolean, writeTime: (time: number) => string }} page
 */
export function writeSharedNotes({ id, friendNames, sharedNotes }, { canShare, writeTime }) {
  if (sharedNotes.length === 0 && !canShare) return null;
  const names = listNames(friendNames);
  return html`<section>
    <h2>Shared from your chats</h2>
    <p>
      ${
        sharedNotes.length === 0
          ? `Your background Claude knows only your brief and this conversation. If one of your chats knows something ${names} could use, you can share it.`
          : `Besides your brief, your background Claude may tell ${names} all of this. Only you see this list.`
      }
    </p>
    ${
      sharedNotes.length > 0 &&
      html`<ul class="plain">
          ${sharedNotes.map(
            ({ id: shareId, text, approvedAt }) =>
              html`<li>
                <div class="muted">You approved this ${writeTime(approvedAt)}</div>
                <p class="words">${text}</p>
                <div class="actions">
                  ${writeAction(
                    "remove-shared-note",
                    { conversationId: id, shareId },
                    "Remove this text",
                    "quiet",
                  )}
                </div>
              </li>`,
          )}
        </ul>
        <p class="muted">
          Removing keeps it from your background Claude from its next start on. What ${names} was
          already told stays told.
        </p>`
    }
    ${
      canShare &&
      html`<div class="actions">
        ${writeAction("offer-share", { conversationId: id }, "Share from a chat")}
      </div>`
    }
  </section>`;
}
