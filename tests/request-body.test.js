import test from "node:test";
import assert from "node:assert/strict";
import { readBody } from "../worker/src/request-body.js";
import { createTestWebsite } from "./test-website.js";

/**
 * A request whose body arrives in pieces, without a Content-Length.
 * @param {string[]} pieces
 */
function sendPieces(pieces) {
  const left = pieces.map((piece) => Buffer.from(piece, "latin1"));
  const state = { isCanceled: false };
  const body = new ReadableStream(
    {
      pull: (controller) => {
        const piece = left.shift();
        if (piece === undefined) controller.close();
        else controller.enqueue(piece);
      },
      cancel: () => {
        state.isCanceled = true;
      },
    },
    { highWaterMark: 0 },
  );
  const request = new Request(
    "https://example.com/",
    /** @type {RequestInit} */ ({
      method: "POST",
      body,
      duplex: "half",
    }),
  );
  return { request, left, state };
}

test("a body is read whole up to the limit, even with a letter split between two pieces", async () => {
  assert.equal(await readBody(sendPieces(["a=caf\xc3", "\xa9"]).request, 7), "a=caf\u00e9");
  assert.equal(await readBody(new Request("https://example.com/"), 7), "");
});

test("reading stops at the limit, whatever the sender says about the length", async () => {
  const { request, left, state } = sendPieces(["1234", "5678", "never read"]);
  assert.equal(await readBody(request, 7), null);
  assert.equal(left.length, 1);
  assert.ok(state.isCanceled);
});

test("a form that is too large is refused, and one within the limit is read", async () => {
  const { server, submit, ada } = createTestWebsite();
  const large = await submit(ada, "/do/pause", { extra: "x".repeat(64 * 1024) });
  assert.equal(large.status, 400);
  assert.match(await large.text(), /That form is too large/);
  assert.equal(server.run(server.ada, "page", "readOverview").you.isPaused, false);
  await submit(ada, "/do/pause", { extra: "x".repeat(60 * 1024) });
  assert.equal(server.run(server.ada, "page", "readOverview").you.isPaused, true);
});
