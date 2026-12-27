// About what a background Claude's answer adds around each message: who wrote it, when, and labels.
const LENGTH_AROUND_MESSAGE = 250;

/**
 * As many of the newest messages as fit in one answer, oldest first.
 * @template {{ text: string }} Message
 * @param {Message[]} messages Oldest first.
 * @param {number} maxLength In characters of JSON, where a line break or a quote takes two.
 * @returns {Message[]}
 */
export function keepNewestMessages(messages, maxLength) {
  let length = 0;
  let start = messages.length;
  while (start > 0) {
    length += JSON.stringify(messages[start - 1].text).length + LENGTH_AROUND_MESSAGE;
    if (length > maxLength) break;
    start -= 1;
  }
  return messages.slice(start);
}
