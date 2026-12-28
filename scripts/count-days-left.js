/**
 * How many whole days are left until a time, or 0 once it has passed.
 * @param {number} endsAt In milliseconds since 1970.
 * @param {number} now In milliseconds since 1970.
 */
export function countDaysLeft(endsAt, now) {
  return Math.max(0, Math.floor((endsAt - now) / 86_400));
}
