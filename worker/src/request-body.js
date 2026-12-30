/**
 * Reads the body of a request or an answer as text, or gives null once it is longer than allowed. It counts what
 * arrives, because the sender writes Content-Length and may leave it out.
 * @param {Pick<Request | Response, "body">} request
 * @param {number} maxBytes
 */
export async function readBody(request, maxBytes) {
  if (request.body === null) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    // Leaving the loop also cancels the rest.
    if (size > maxBytes) return null;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}
