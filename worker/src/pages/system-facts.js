import { writeFingerprint } from "../link/link-card.js";
import { html } from "./html.js";

/**
 * A system as both owners compare it, with its address exactly as it's stored.
 * @param {string} title
 * @param {{ name: string, address?: string, publicKey?: import("../link/signed-json.js").PublicKey }} system
 */
export const writeSystemFacts = (title, { name, address, publicKey }) =>
  html`<h3>${title}</h3>
    <dl>
      <dt>Name</dt>
      <dd>${name}</dd>
      ${
        address !== undefined &&
        html`<dt>Address</dt>
          <dd>${address}</dd>`
      }
      ${
        publicKey !== undefined &&
        html`<dt>Key</dt>
          <dd>${writeFingerprint(publicKey)}</dd>`
      }
    </dl>`;
