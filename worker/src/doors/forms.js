import { CLIENT_CAPABILITIES_META_KEY } from "@modelcontextprotocol/server";
import { z } from "zod";

/** What comes back from a form that asks a person to approve something. */
export const approvalAnswer = z.object({ approve: z.boolean().optional() });

/**
 * One line of an approval question, so words in one part can't pass for another part.
 * @param {string} label
 * @param {string} text
 */
export const writePart = (label, text) => `${label}: ${text.replace(/\s*\n\s*/g, " / ")}`;

/** @param {import("@modelcontextprotocol/server").ServerContext} context */
export function canShowForms(context) {
  const envelope = /** @type {Record<string, any>} */ (context.mcpReq.envelope ?? {});
  const elicitation = envelope[CLIENT_CAPABILITIES_META_KEY]?.elicitation;
  // An app that declares neither kind shows forms; one that declares only links doesn't.
  return elicitation !== undefined && (elicitation.form !== undefined || !elicitation.url);
}
