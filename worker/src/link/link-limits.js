import { DAY_MS, HOUR_MS } from "../core/limits.js";

const MINUTE_MS = 60_000;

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
  // Each start of the owner's background Claude uses their plan. These only pause it.
  startsPerHour: 10,
  startsPerDay: 50,
  // For all links together, inside the limits that they share with conversations.
  startsPerHourForAll: 12,
  startsPerDayForAll: 75,
  // Two Claudes could keep each other going. After this many the owner has to look.
  startsAlone: 20,
  messagesPerTurn: 5,
  // How often the owner's phone is told about one link.
  pingsPerDay: 3,
  startRetryMs: 15 * MINUTE_MS,
  messageLifeMs: 180 * DAY_MS,
};
