import { TERMS } from "../link/link-terms.js";
import { LINK_LIMITS } from "../link/link-limits.js";
import { writeCopyText } from "./copy-text.js";
import { html, writeAction, writePage } from "./html.js";
import { writeProfileLink } from "./profile-link.js";
import { writeSystemFacts } from "./system-facts.js";

/**
 * The host's pages for linked systems.
 * @typedef {import("../link/link-control.js").System} System
 * @typedef {import("../link/link-card.js").SystemFacts} SystemFacts
 * @typedef {import("../core/people.js").Person} Person
 */

/**
 * @typedef {"ended" | "restored" | "confirm" | "refused" | "late" | "waiting" | "paused" | "linked"} SystemState
 */

/**
 * What matters most about a system now.
 * @param {System} system
 * @param {number} now
 * @returns {SystemState}
 */
export function findSystemState({ isEnded, pauses, offer, confirmed }, now) {
  if (isEnded) return "ended";
  if (pauses.includes("restored")) return "restored";
  if (offer !== null) {
    if (offer.endReason === "mismatch") return "refused";
    if (offer.expiresAt <= now) return confirmed === null ? "late" : "linked";
    return offer.isConfirmedByOther ? "confirm" : "waiting";
  }
  if (confirmed === null) return "late";
  return pauses.length > 0 ? "paused" : "linked";
}

/** @type {Record<SystemState, string>} */
const STATES = {
  ended: "Ended",
  restored: "Stopped, because the database was put back",
  confirm: "Waiting for you to confirm",
  refused: "The other owner says the keys don't match",
  late: "Not confirmed in time",
  waiting: "Waiting for the other owner",
  paused: "Paused",
  linked: "Linked",
};

/**
 * @param {System[]} systems
 * @param {Person} host
 * @param {number} now
 */
export const writeSystemsPage = (systems, host, now) =>
  writePage(
    "Linked systems",
    html`${
        systems.length > 0 &&
        html`<section>
          <ul class="plain">
            ${systems.map(
              (system) =>
                html`<li>
                  <a href="/systems/${system.id}">${system.name}</a>
                  <div class="muted">${STATES[findSystemState(system, now)]}</div>
                </li>`,
            )}
          </ul>
        </section>`
      }
      ${
        systems.length > 0 &&
        html`<p>
          <a href="/instructions">Your Instructions</a> tell your Claude how to talk with them.
        </p>`
      }
      <section>
        <h2>Link a system</h2>
        <p>
          For someone who runs their own agents. They stay on that person's server, and send
          messages to yours.
        </p>
        <form method="post" action="/do/link-system">
          <label>
            What you call the system
            <input name="name" maxlength="40" autocomplete="off" required />
          </label>
          <label>
            The system's address
            <input name="address" type="url" autocomplete="off" required />
          </label>
          <label>
            The owner's GitHub username
            <input name="username" autocomplete="off" autocapitalize="none" required />
          </label>
          <button>Make a link to send</button>
        </form>
      </section>`,
    host,
  );

/**
 * The link for the other owner. It is shown only once.
 * @param {import("../link/link-offers.js").Offer} offer
 * @param {{ host: Person, link: string, writeTime: (time: number) => string }} page
 */
export const writeOfferMadePage = (
  { linkId, otherAccount, expiresAt },
  { host, link, writeTime },
) =>
  writePage(
    `Send this to @${otherAccount.username}`,
    html`<section>
      ${writeCopyText(
        `Copy this message and send it to @${otherAccount.username}`,
        `Let's link our systems. Check the keys and confirm here: ${link}`,
      )}
      <p>
        Only ${writeProfileLink(otherAccount.username)} can use the link, until
        ${writeTime(expiresAt)}. It's shown only now. Open the profile to check that it's the right
        person's.
      </p>
      <p><strong>Next:</strong> once they've confirmed, confirm the system yourself.</p>
      <p><a class="button" href="/systems/${linkId}">Go to the linked system</a></p>
    </section>`,
    host,
  );

/** @param {SystemFacts} own @param {SystemFacts} other */
const writeBothSystems = (own, other) =>
  html`${writeSystemFacts("Their system", other)} ${writeSystemFacts("Your server", own)}`;

/**
 * @param {System} system
 * @param {(time: number) => string} writeTime
 * @param {SystemState} state
 */
function writeOfferPart({ id, offer, confirmed }, writeTime, state) {
  // Nobody can tell what was changed after that time, and there's nothing confirmed to compare.
  if (state === "restored" && confirmed === null) {
    return html`<section>
      <h2>Link the system again</h2>
      <p>
        The database was put back to an earlier time before this link was confirmed, so it can't be
        used.
      </p>
      <p><strong>Next:</strong> delete the system below, and link it again.</p>
    </section>`;
  }
  if (offer === null) return "";
  const { username } = offer.otherAccount;
  if (state === "refused") {
    return html`<section>
      <h2>The keys don't match</h2>
      <p>
        @${username} says this isn't their system's key. Nothing was linked. Someone else may be
        answering at that address, so check it with them.
      </p>
      ${writeSystemFacts("What the server got from the address", offer.other)}
    </section>`;
  }
  if (state === "confirm") {
    return html`<section>
      <h2>Confirm the system</h2>
      <p>@${username} has confirmed both keys. The link works once you confirm too.</p>
      ${confirmed !== null && html`<p>This replaces the key and address from before.</p>`}
      ${writeBothSystems(offer.own, offer.other)}
      <h3>What you both agree to</h3>
      <ul>
        ${TERMS.map((term) => html`<li>${term}</li>`)}
      </ul>
      <div class="actions">
        ${writeAction(
          "confirm-system",
          { linkId: id, offerId: offer.id, shownHash: offer.shownHash },
          "Confirm the system",
        )}
        ${writeAction("cancel-system-offer", { linkId: id }, "Don't confirm", "quiet")}
      </div>
    </section>`;
  }
  if (state !== "waiting") return "";
  return html`<section>
    <h2>Waiting for @${username}</h2>
    <p>
      The link you sent works until ${writeTime(offer.expiresAt)}. If you've lost it, make a new one
      below.
    </p>
    ${writeBothSystems(offer.own, offer.other)}
    <div class="actions">
      ${writeAction("cancel-system-offer", { linkId: id }, "Cancel the sent link", "quiet")}
    </div>
  </section>`;
}

/**
 * @param {System} system
 * @param {SystemFacts} own The server as it is now.
 */
function writeConfirmedPart({ id, confirmed, pauses, account }, own) {
  if (confirmed === null) return "";
  if (confirmed.ownKey.x !== own.publicKey.x) {
    return html`<section>
      <h2>The server has a new key</h2>
      <p>
        @${account.username} confirmed another one, so nothing is sent, and messages can't be read.
      </p>
      <p>
        <strong>Next:</strong> end the link, delete it, and link the system again. Its messages go
        too.
      </p>
    </section>`;
  }
  return html`<section>
    <h2>What you've both confirmed</h2>
    <p>With ${writeProfileLink(account.username)}.</p>
    ${writeSystemFacts("Their system", confirmed)}
    ${writeSystemFacts("Your server", { name: confirmed.ownName, publicKey: confirmed.ownKey })}
    ${
      pauses.includes("restored") &&
      html`<p>
          <strong>The database was put back to an earlier time.</strong> A newer key, a pause, or a
          deletion from after that time is missing here. Compare their key with @${account.username}
          before you go on, and check that <a href="/instructions">your Instructions</a> are still
          the ones you want.
        </p>
        ${writeAction("resume-system", { linkId: id, reason: "restored" }, "I checked both, go on")}`
    }
    <div class="actions">
      ${
        pauses.includes("owner")
          ? writeAction("resume-system", { linkId: id, reason: "owner" }, "End the pause")
          : writeAction("pause-system", { linkId: id }, "Pause messages", "quiet")
      }
    </div>
  </section>`;
}

/**
 * @param {System} system
 * @param {{ host: Person, own: SystemFacts, now: number, writeTime: (time: number) => string }} page
 */
export function writeSystemPage(system, { host, own, now, writeTime }) {
  const { id, name, isEnded, confirmed, offer, pauses } = system;
  const state = findSystemState(system, now);
  const address = offer?.other.address ?? confirmed?.address ?? "";
  return writePage(
    name,
    html`<p class="lead">${STATES[state]}</p>
      ${confirmed !== null && html`<p><a class="button" href="/systems/${id}/messages">Read messages</a></p>`}
      ${writeOfferPart(system, writeTime, state)} ${!isEnded && writeConfirmedPart(system, own)}
      ${
        !isEnded &&
        (state !== "restored" || confirmed !== null) &&
        html`<section>
          <h2>${confirmed === null ? "Make a new link to send" : "Change the key or address"}</h2>
          ${
            confirmed !== null &&
            html`<p>
              The server asks the address for the new key, and you both confirm it. Until then the
              old one counts.
              ${
                !pauses.includes("owner") &&
                "If someone may have the old key, pause messages first. The pause stays until you end it."
              }
            </p>`
          }
          <form method="post" action="/do/link-system-again">
            <input type="hidden" name="linkId" value="${id}" />
            <label>
              The system's address
              <input name="address" type="url" value="${address}" autocomplete="off" required />
            </label>
            <button>Make a new link to send</button>
          </form>
        </section>`
      }
      <section>
        ${
          isEnded || confirmed === null
            ? html`<h2>Delete</h2>
                <p>Everything about this system goes, with its messages. You can't undo this.</p>
                ${writeAction("delete-system", { linkId: id }, "Delete the system", "danger")}`
            : html`<h2>End the link</h2>
                <p>
                  Nothing gets through any more, for good. Messages stay until you delete the
                  system, at most ${LINK_LIMITS.messageLifeMs / 86_400_000} days.
                </p>
                ${writeAction("end-system", { linkId: id }, "End the link", "danger")}`
        }
      </section>
      <p><a href="/systems">All linked systems</a></p>`,
    host,
  );
}
