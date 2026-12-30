import { TERMS } from "../link/link-terms.js";
import { writeCopyText } from "./copy-text.js";
import { html, writePage } from "./html.js";
import { writeSystemFacts } from "./system-facts.js";

/**
 * What the owner of another system sees. They have no account here, so none of these pages has a menu
 * for members.
 * @typedef {import("../link/link-offers.js").Offer} Offer
 */

/**
 * Before they sign in, it says nothing about the link but who sent it.
 * @param {string} hostName
 * @param {string} signInPath
 */
export const writeOfferSignInPage = (hostName, signInPath) =>
  writePage(
    `Link your system to ${hostName}'s`,
    html`<section>
      <p>
        ${hostName} wants to link your two systems, so that your agents can send each other
        messages.
      </p>
      <p>
        <strong>Next:</strong> sign in with GitHub, so ${hostName} knows that it's you. Then compare
        the keys.
      </p>
      <p><a class="button" href="${signInPath}">Sign in with GitHub</a></p>
      <p class="muted">
        GitHub tells the server only your username and account number. This doesn't make an account
        for you here.
      </p>
    </section>`,
  );

/** The same for every link that can't be used, so it tells nobody which ones existed. */
export const writeGoneOfferPage = () =>
  writePage(
    "This link no longer works",
    html`<section>
      <p>It works for 3 days, and until a newer one is made.</p>
      <p><strong>Next:</strong> ask the person who sent it for a new one.</p>
    </section>`,
  );

/**
 * It leaves out the key that the server got for their system. Someone else may be answering at that
 * address, and a key copied from here would then pass the check.
 * @param {Offer} offer
 * @param {{ hostName: string, confirmPath: string, rejectPath: string }} page
 */
export const writeOfferPage = (offer, { hostName, confirmPath, rejectPath }) =>
  writePage(
    "Is this your system?",
    html`<section>
        <p>You're signed in to GitHub as @${offer.otherAccount.username}.</p>
        ${writeSystemFacts("Your system", { name: offer.other.name, address: offer.other.address })}
        <form method="post" action="${confirmPath}">
          <input type="hidden" name="shownHash" value="${offer.shownHash}" />
          <label>
            Paste the key that your own system shows
            <input
              name="key"
              autocomplete="off"
              autocapitalize="none"
              spellcheck="false"
              required
            />
          </label>
          <p class="muted">
            Ask your coding agent for it. The server compares it with the key it got from your
            system's address.
          </p>
          <h3>What you both agree to</h3>
          <ul>
            ${TERMS.map((term) => html`<li>${term}</li>`)}
          </ul>
          <button>Confirm my system</button>
        </form>
        <div class="actions">
          <form method="post" action="${rejectPath}">
            <input type="hidden" name="shownHash" value="${offer.shownHash}" />
            <button class="danger">The keys don't match</button>
          </form>
        </div>
      </section>
      <section>
        ${writeSystemFacts(`${hostName}'s system`, offer.own)}
        <dl>
          <dt>Connection</dt>
          <dd>${offer.linkId}</dd>
          <dt>Conversation</dt>
          <dd>${offer.threadId}</dd>
          <dt>Terms</dt>
          <dd>Version ${offer.termsVersion}</dd>
        </dl>
        <p class="muted">Your system needs these. The next page has them in one piece to copy.</p>
      </section>`,
  );

/** @param {Offer} offer */
const writeSettings = ({ linkId, threadId, termsVersion, own, other }) =>
  JSON.stringify({
    connection_id: linkId,
    context_id: threadId,
    terms_version: termsVersion,
    your_name: other.name,
    their_name: own.name,
    their_address: own.address,
    their_public_key: own.publicKey,
  });

/**
 * @param {Offer} offer
 * @param {string} hostName
 */
export const writeConfirmedOfferPage = (offer, hostName) =>
  writePage(
    offer.endReason === "confirmed" ? "Your systems are linked" : "You've confirmed your system",
    html`<section>
      <ol>
        <li>
          <strong>Give your system what it needs.</strong> It has nothing secret in it.
          ${writeCopyText(
            "Copy this message and paste it into your coding agent",
            `Save this link in my system, and accept messages for it only with this key: ${writeSettings(offer)}`,
          )}
        </li>
        ${
          offer.endReason === null &&
          html`<li>
            <strong>Tell ${hostName} that you've confirmed.</strong> The link works once ${hostName}
            has confirmed too. The server can't notify anyone.
          </li>`
        }
      </ol>
    </section>`,
  );

/** @param {string} hostName */
export const writeRejectedOfferPage = (hostName) =>
  writePage(
    "Nothing was linked",
    html`<section>
      <p>The link you were sent no longer works, and ${hostName} sees that the keys don't match.</p>
      <p>
        <strong>Next:</strong> tell ${hostName}, and check your system's address together. Someone
        else may be answering there.
      </p>
    </section>`,
  );
