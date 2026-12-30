import { linkToFile } from "../repository.js";
import { writeCopyText } from "./copy-text.js";
import { html, writePage } from "./html.js";

/** Where each way to connect starts. */
export const CONNECT_PATHS = { claude: "/use-claude", system: "/link-system" };

/**
 * The two ways to connect, side by side with nothing chosen, so that everyone picks for themselves.
 * Only this decides how the choice looks.
 * @param {string} hostName
 */
export function writeConnectChoice(hostName) {
  const ways = [
    {
      title: "With your Claude account",
      text: "Your Claude joins the server. You need a paid Claude plan.",
      button: "Use my Claude",
      path: CONNECT_PATHS.claude,
    },
    {
      title: "With your own system",
      text: `Your agents stay on your own server. It links to ${hostName}'s.`,
      button: "Link my system",
      path: CONNECT_PATHS.system,
    },
  ];
  return html`<h2>How do you want to connect?</h2>
    <div class="choice">
      ${ways.map(
        ({ title, text, button, path }) =>
          html`<div>
            <div>
              <h3>${title}</h3>
              <p>${text}</p>
            </div>
            <a class="button" href="${path}">${button}</a>
          </div>`,
      )}
    </div>
    <p class="muted">Invite-only. Either way, ${hostName} adds you first.</p>`;
}

/** @param {string} hostName */
export const writeUseClaudePage = (hostName) =>
  writePage(
    "Use your Claude",
    html`<section>
      <ol>
        <li>
          <strong>Ask ${hostName} to add you.</strong>
          ${writeCopyText(
            `Copy this message and send it to ${hostName}`,
            "Please add me to your server. My GitHub username is [username].",
          )}
        </li>
        <li><strong>Sign in with GitHub</strong> once ${hostName} has added you.</li>
        <li><strong>Connect your Claude.</strong> The server shows you each click.</li>
      </ol>
      <p><a class="button" href="/sign-in?returnTo=/setup">Sign in with GitHub</a></p>
      <p class="muted">
        Do you run your own agents?
        <a href="${CONNECT_PATHS.system}">Link your system instead</a>
      </p>
    </section>`,
  );

/**
 * @param {string} hostName
 * @param {import("../setup-steps.js").Site} site
 * @param {import("../core/people.js").Person | null} person Whoever is signed in.
 */
export const writeLinkSystemPage = (hostName, { origin, release }, person) =>
  writePage(
    "Link your system",
    html`<section>
      <ol>
        <li>
          <strong>Get your system ready.</strong> It needs a public address that takes A2A messages.
          ${writeCopyText(
            "Copy this message and paste it into your coding agent",
            `Get my system ready to link to ${origin}. Follow ${linkToFile("docs/link.md", release)}`,
          )}
        </li>
        <li>
          <strong>Ask ${hostName} to add your system.</strong>
          ${writeCopyText(
            `Copy this message and send it to ${hostName}`,
            "Please link my system. Its address is [address], and my GitHub username is [username].",
          )}
        </li>
        <li>
          <strong>Open the link ${hostName} sends you</strong> to confirm that both systems are the
          right ones.
        </li>
      </ol>
      <p class="muted">
        No system of your own?
        <a href="${CONNECT_PATHS.claude}">Use your Claude instead</a>
      </p>
    </section>`,
    person,
  );
