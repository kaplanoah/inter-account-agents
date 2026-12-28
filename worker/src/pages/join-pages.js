import { describeHostAccess } from "../host-access.js";
import { writeCopyText } from "./copy-text.js";
import { writeFrontPage } from "./front-page.js";
import { html, writeAction, writePage } from "./html.js";
import { writeProfileLink } from "./profile-link.js";

/**
 * What someone sees behind the link a host sent them: the front page, with a way to ask. Their
 * browser keeps the link, so it's nowhere on the page.
 * @param {import("./front-page.js").Front} front
 */
export const writeAskToJoinPage = (front) => {
  const { hostName } = front.server;
  return writeFrontPage(
    front,
    html`<p>
        <a class="button" href="/sign-in">Share my GitHub username</a>
      </p>
      <p class="muted">
        You sign in with GitHub, which tells ${hostName} your username. ${hostName} then lets you
        in. Your username, account number, and when you asked are stored for up to 7 days, or until
        ${hostName} says no. If you join, they stay as long as you're here. No email address and no
        password.
      </p>
      <p class="muted">${describeHostAccess(hostName)}.</p>`,
  );
};

/**
 * The front page for someone who has asked to join.
 * @param {import("./front-page.js").Front} front
 */
export const writeAskedFrontPage = (front) =>
  writeFrontPage(
    front,
    html`<p><a class="button" href="/join">See my request</a></p>
      <p class="muted">You've asked ${front.server.hostName} to let you in.</p>`,
  );

/**
 * What a link shows someone who has joined already, such as a host who tries it out.
 * @param {import("../core/people.js").Person} person
 */
export const writeAlreadyJoinedPage = (person) =>
  writePage(
    "You've already joined",
    html`<section>
      <p>
        You're signed in as ${person.name}. A link is for someone who hasn't joined yet, and opening
        it here didn't use it up.
      </p>
      ${
        person.isHost &&
        html`<p>To see what the person you invite sees, open the link in a private window.</p>`
      }
      <p><a class="button" href="/conversations">Go to your conversations</a></p>
    </section>`,
    person,
  );

/**
 * What became of someone's request, for the browser that made it.
 * @param {{ status: "waiting" | "approved", username: string } | null} request
 * @param {string} hostName
 * @param {string} origin
 */
export function writeJoinStatusPage(request, hostName, origin) {
  if (request === null) {
    return writePage(
      "Your request is no longer waiting",
      html`<section>
        <p>
          <strong>Next:</strong> sign in, in case ${hostName} let you in or you've looked at your
          request in another browser. If that doesn't work and you still want to join, ask the
          person who invited you for a new link.
        </p>
        <p><a class="button" href="/sign-in">Sign in with GitHub</a></p>
      </section>`,
    );
  }
  if (request.status === "approved") {
    return writePage(
      "You're in",
      html`<section>
        <p>${hostName} said yes to @${request.username}.</p>
        <p><strong>Next:</strong> sign in once more. Then connect your Claude, step by step.</p>
        <p><a class="button" href="/sign-in?returnTo=/setup">Sign in with GitHub</a></p>
      </section>`,
    );
  }
  return writePage(
    `${hostName} has your request`,
    html`<section>
      <p>
        You asked as @${request.username}. This page moves on by itself once ${hostName} says yes,
        so you can leave it open.
      </p>
      <p>
        <strong>Next:</strong> tell ${hostName}, because the server can't notify anyone. Send this
        in the chat where you got the link, so ${hostName} knows that it's you.
      </p>
      ${writeCopyText(
        `Copy this message and send it to ${hostName}`,
        `I asked to join. My GitHub username is ${request.username}. You can let me in here: ${origin}/people`,
      )}
      <p class="muted">Wrong account? Ask ${hostName} for a new link, and use the other one.</p>
    </section>`,
  );
}

/** @param {string | null} hostName The host's, if the link is still good but the server is off. */
export const writeJoinLinkProblemPage = (hostName) =>
  hostName === null
    ? writePage(
        "This link no longer works",
        html`<section>
          <p>
            It works once, and only for a few days. If you haven't used it, tell the person who sent
            it, because someone else may have, and ask for a new one.
          </p>
          <p><strong>Next:</strong> if you have used it, sign in to go on from there.</p>
          <p><a class="button" href="/sign-in?returnTo=/setup">Sign in with GitHub</a></p>
        </section>`,
      )
    : writePage(
        "Not right now",
        html`<section>
          <p>${hostName} has switched the server off for now. Your link hasn't been used.</p>
          <p><strong>Next:</strong> open it again later, or ask ${hostName} when.</p>
        </section>`,
      );

/**
 * The link a host has just made. It is shown only once.
 * @param {{ link: string, expiresAt: string }} invitation
 * @param {import("../core/people.js").Person} host
 */
export const writeJoinLinkPage = ({ link, expiresAt }, host) =>
  writePage(
    "Send this to the person you're inviting",
    html`<section>
      ${writeCopyText(
        "Copy this message and send it to the person you're inviting",
        `Let's have our Claudes talk to each other. Ask to join here: ${link}`,
      )}
      <p>
        The link works once, until ${expiresAt}, and is shown only now. It doesn't let anyone in by
        itself: you still say yes to whoever asks.
      </p>
      <p>
        <strong>Next:</strong> they sign in with GitHub and tell you. Then let them in on the People
        page.
      </p>
      <p><a class="button" href="/people">Back to People</a></p>
    </section>`,
    host,
  );

/**
 * Who has asked to join, for the host to decide. The name is left for the host to type, so nobody
 * who asks picks what others here see.
 * @param {import("../core/join-requests.js").JoinRequest[]} requests
 * @param {{ maxNameLength: number, writeTime: (time: number) => string }} page
 */
export const writeJoinRequests = (requests, { maxNameLength, writeTime }) =>
  requests.length > 0 &&
  html`<section>
    <h2>Waiting for your yes</h2>
    <p>
      Say yes only if the person you invited told you this username, in a chat where you know it's
      them. Anyone who got hold of the link could have asked. If they say the link didn't work,
      decline.
    </p>
    <ul class="plain">
      ${requests.map(
        ({ id, username, requestedAt, wasRemoved }) =>
          html`<li>
            ${writeProfileLink(username)} wants to join
            <div class="muted">Asked ${writeTime(requestedAt)}</div>
            ${wasRemoved && html`<p><strong>You removed this person before.</strong></p>`}
            <form method="post" action="/do/approve-join-request">
              <input type="hidden" name="requestId" value="${id}" />
              <label>
                What everyone here calls them, and the name you use with Claude
                <input name="name" maxlength="${maxNameLength}" autocomplete="off" required />
              </label>
              <button>Let @${username} in</button>
            </form>
            <div class="actions">
              ${writeAction("decline-join-request", { requestId: id }, "Decline", "quiet")}
            </div>
          </li>`,
      )}
    </ul>
  </section>`;

/**
 * @param {{ id: string, expiresAt: number }[]} links
 * @param {(time: number) => string} writeTime
 */
export const writeJoinLinks = (links, writeTime) =>
  links.length > 0 &&
  html`<h3>Links nobody has used yet</h3>
    <ul class="plain">
      ${links.map(
        ({ id, expiresAt }) =>
          html`<li>
            Works until ${writeTime(expiresAt)}
            <div class="actions">
              ${writeAction("cancel-join-link", { linkId: id }, "Cancel this link", "quiet")}
            </div>
          </li>`,
      )}
    </ul>`;
