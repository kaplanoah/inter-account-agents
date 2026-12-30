import { LINK_LIMITS } from "../link/link-limits.js";
import { html, writeAction, writePage } from "./html.js";

/**
 * The person's own Instructions.
 * @param {import("../link/instructions.js").Instructions} instructions
 * @param {{ person: import("../core/people.js").Person, writeTime: (time: number) => string }} page
 */
export const writeInstructionsPage = ({ text, isReadable, changedAt }, { person, writeTime }) =>
  writePage(
    "Instructions",
    html`<section>
      <p>
        How your Claude should talk with linked systems for you, such as what it may share and when
        to ask you first.
      </p>
      <ul>
        <li>
          Write them as if everyone you're linked with reads them. A Claude could repeat them.
        </li>
        <li>Leave out passwords and anything secret.</li>
        <li>They never replace your yes to something that needs it.</li>
      </ul>
      ${!isReadable && html`<p class="notice">Your Instructions can't be read. If that is still so in a few minutes, write them again below.</p>`}
      <form method="post" action="/do/save-instructions">
        <label>
          Your Instructions
          <textarea name="text" rows="12" maxlength="${LINK_LIMITS.instructionsLength}" required>
${isReadable && text}</textarea>
        </label>
        <button>Save Instructions</button>
      </form>
      ${
        changedAt !== null &&
        html`<p class="muted">Last changed ${writeTime(changedAt)}</p>
          ${writeAction("clear-instructions", {}, "Clear Instructions", "danger")}`
      }
      <p><a href="/systems">Linked systems</a></p>
    </section>`,
    person,
  );
