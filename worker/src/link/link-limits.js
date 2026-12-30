import { DAY_MS, HOUR_MS } from "../core/limits.js";

/** What the server allows each link. Every number is for one link, so no link uses up another's,
 * and for one direction. */
export const LINK_LIMITS = {
  textLength: 8000,
  instructionsLength: 3000,
  messagesPerHour: 60,
  messagesPerDay: 300,
  // How soon the other side may try again when nobody knows when a pause ends.
  pauseRetryMs: HOUR_MS,
  maxLinks: 10,
  offersPerDay: 10,
  offerLifeMs: 3 * DAY_MS,
  messageLifeMs: 180 * DAY_MS,
};
