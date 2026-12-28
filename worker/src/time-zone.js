/**
 * The time zone Cloudflare thinks a visitor is in.
 * @param {Request} request
 */
export const readTimeZone = (request) =>
  /** @type {{ cf?: { timezone?: string } }} */ (request).cf?.timezone ?? "UTC";
