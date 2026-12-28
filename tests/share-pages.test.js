import test from "node:test";
import assert from "node:assert/strict";
import { finishSetup } from "./test-server.js";
import { createTestWebsite } from "./test-website.js";

const TEXT = 'We use <b>branch</b> protection.\n"Two" people review.';

/** Ada and Sam in an open conversation, with Ada at the website. */
function createSharingWebsite() {
  const website = createTestWebsite();
  const { server, ada, join } = website;
  const sam = join("Sam", "github:2");
  const conversationId = server.openConversation(ada.personId, sam.personId);
  const press = (
    /** @type {string} */ action,
    /** @type {Record<string, string>} */ fields,
    browser = ada,
  ) => website.submit(browser, `/do/${action}`, fields);
  /** Presses the button, and gives the request's page. */
  const offer = async () => {
    const answer = await press("offer-share", { conversationId });
    const path = answer.headers.get("Location") ?? "";
    assert.match(path, /^\/requests\//);
    return { path, requestId: path.slice("/requests/".length) };
  };
  /** Gives the page with the code, and the code. */
  const makeCode = async (/** @type {string} */ requestId) => {
    const page = await press("make-share-code", { requestId, wanted: "" });
    const body = await page.clone().text();
    const [, code] = /answer request ([\w-]+)\./.exec(body) ?? [];
    return { page, body, code };
  };
  return { ...website, sam, conversationId, press, offer, makeCode };
}

const readScripts = (/** @type {Response} */ page) =>
  /script-src ([^;]*)/.exec(page.headers.get("Content-Security-Policy") ?? "")?.[1] ?? "none";

test("someone shares from a chat, from the conversation's page to their yes", async () => {
  const { server, ada, browse, press, offer, makeCode, conversationId } = createSharingWebsite();
  const start = await (await browse(ada, `/conversations/${conversationId}`)).text();
  assert.match(start, /action="\/do\/offer-share"[^]*?Share from a chat/);

  const { path, requestId } = await offer();
  const { page, body, code } = await makeCode(requestId);
  assert.match(body, /Show me what you&#39;d share first\./);
  assert.notEqual(readScripts(page), "none", "the message has a copy button");
  server.run(ada.personId, "chat", "proposeShare", { code, text: TEXT });

  const list = await (await browse(ada, "/conversations")).text();
  assert.match(list, new RegExp(`class="button" href="${path}"`));
  const decision = await browse(ada, path);
  assert.equal(readScripts(decision), "none", "nothing runs where someone decides");
  const shown = await decision.text();
  assert.match(shown, /textarea \{[^}]*field-sizing: content/, "the box shows all of a long text");
  assert.match(shown, /We use &lt;b&gt;branch&lt;\/b&gt; protection\.\n&quot;Two&quot; people/);
  const [, shareId] = /name="shareId" value="([^"]+)"/.exec(shown) ?? [];
  const answer = await press("approve-share", { shareId, text: `${TEXT} We agree.` });
  assert.equal(answer.headers.get("Location"), `/conversations/${conversationId}`);
  const after = await (await browse(ada, `/conversations/${conversationId}`)).text();
  assert.match(after, /people review\. We agree\./);
  assert.match(after, /Remove this text/);
  assert.equal((await browse(ada, path)).status, 400, "the request is closed");
});

test("opening pages makes no code and shares nothing", async () => {
  const { server, ada, browse, offer, makeCode } = createSharingWebsite();
  const { path, requestId } = await offer();
  const { code } = await makeCode(requestId);
  await browse(ada, path);
  const again = await (await browse(ada, path)).text();
  assert.ok(!again.includes(code), "the code is shown only once");
  server.run(ada.personId, "chat", "readRequestByCode", { code });
});

test("someone turns a draft down, writes their own, and takes it back", async () => {
  const { server, ada, browse, press, offer, makeCode, conversationId } = createSharingWebsite();
  const { path, requestId } = await offer();
  const { code } = await makeCode(requestId);
  server.run(ada.personId, "chat", "proposeShare", { code, text: TEXT });
  const [, shareId] =
    /name="shareId" value="([^"]+)"/.exec(await (await browse(ada, path)).text()) ?? [];
  assert.equal((await press("discard-share", { shareId })).headers.get("Location"), path);
  assert.doesNotMatch(await (await browse(ada, path)).text(), /protection/);

  await press("answer-request", { requestId, text: "In my own words." });
  const conversation = `/conversations/${conversationId}`;
  const page = await (await browse(ada, conversation)).text();
  assert.match(page, /In my own words\./);
  const [, noteId] = /name="shareId" value="([^"]+)"/.exec(page) ?? [];
  await press("remove-shared-note", { conversationId, shareId: noteId });
  assert.doesNotMatch(await (await browse(ada, conversation)).text(), /In my own words/);
});

test("nobody else sees or decides on a request", async () => {
  const { sam, browse, press, offer } = createSharingWebsite();
  const { path, requestId } = await offer();
  assert.equal((await browse(sam, path)).status, 400);
  const answer = await press("answer-request", { requestId, text: "Hi" }, sam);
  assert.equal(answer.status, 400);
});

test("a request from their background Claude leads from every page to one decision", async () => {
  const { server, ada, browse, press, conversationId } = createSharingWebsite();
  finishSetup(server, ada.personId);
  const [{ code }] = server.wake();
  server.openTurn(ada.personId, code);
  server.run(ada.personId, "background", "finishTurn", {
    code,
    outcome: "needs_owner",
    note: "Sam asks how you review changes.",
    nextStep: "Decide what to share.",
    needs: "How <i>you</i> review changes",
  });
  assert.match(
    await (await browse(ada, "/conversations")).text(),
    /Your Claude needs something from you/,
  );
  const page = await (await browse(ada, `/conversations/${conversationId}`)).text();
  const [, path] = /class="button" href="(\/requests\/[^"]+)">Open the request/.exec(page) ?? [];
  assert.ok(path);
  const request = await (await browse(ada, path)).text();
  assert.match(request, /asks for<\/dt>\s*<dd>How &lt;i&gt;you&lt;\/i&gt; review changes/);
  assert.match(request, /name="wanted"[^>]*>\s*<\/textarea>/, "their owner's words start empty");
  const requestId = path.slice("/requests/".length);
  await press("decline-request", { requestId });
  assert.match(
    await (await browse(ada, `/conversations/${conversationId}`)).text(),
    /Your Claudes are talking/,
  );
});
