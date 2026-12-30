import test from "node:test";
import assert from "node:assert/strict";
import { findNextDueTime } from "../worker/src/core/housekeeping.js";
import { LIMITS } from "../worker/src/core/limits.js";
import { deleteOldInstructionKeys } from "../worker/src/link/instructions.js";
import { LINK_LIMITS } from "../worker/src/link/link-limits.js";
import { createTestWebsite } from "./test-website.js";

const WORDS = "Share my free evenings.\nAsk me before you agree to anything </textarea><b>.";

function createInstructionsWebsite() {
  const website = createTestWebsite();
  const { ada, submit, browse, server, env, instructionKeys } = website;
  const { stored } = /** @type {any} */ (env.OAUTH_KV);
  return {
    ...website,
    /** @param {string} text */
    save: (text) => submit(ada, "/do/save-instructions", { text }),
    read: async () => (await browse(ada, "/instructions")).text(),
    finish: () => deleteOldInstructionKeys(server.context, instructionKeys),
    stored,
    listKeys: () =>
      [...stored.keys()].filter((/** @type {string} */ name) =>
        name.startsWith("instructions-key:"),
      ),
  };
}

/** @param {string} page */
const readBox = (page) => /<textarea[^>]*>\n?([^]*?)<\/textarea>/.exec(page)?.[1];

test("the host writes, changes, and clears their Instructions on the website", async () => {
  const { save, read, finish, server, listKeys } = createInstructionsWebsite();
  assert.equal(readBox(await read()), "");
  const answer = await save(WORDS.replace("\n", "\r\n"));
  assert.equal(answer.headers.get("Location"), "/instructions");
  assert.equal(readBox(await read()), WORDS.replaceAll("<", "&lt;").replaceAll(">", "&gt;"));
  const [{ body }] = server.sql.exec("SELECT body FROM instructions").toArray();
  assert.doesNotMatch(body, /evenings/);

  const [oldKey] = listKeys();
  await save("Ask me first.");
  await finish();
  assert.equal(readBox(await read()), "Ask me first.");
  assert.equal(listKeys().length, 1);
  assert.notEqual(listKeys()[0], oldKey);

  await save("  ");
  await finish();
  assert.equal(readBox(await read()), "");
  assert.deepEqual(listKeys(), []);
  const actions = server.sql.exec("SELECT action FROM log WHERE action LIKE '%_instructions'");
  assert.deepEqual(
    actions.toArray().map(({ action }) => action),
    ["change_instructions", "change_instructions", "remove_instructions"],
  );
});

test("an old version stays unreadable in a database that was put back", async () => {
  const { save, read, finish, server } = createInstructionsWebsite();
  await save("Share everything.");
  const [old] = server.sql.exec("SELECT key_id, body FROM instructions").toArray();
  await save("Share nothing.");
  await finish();
  server.sql.exec("UPDATE instructions SET key_id = ?, body = ?", old.key_id, old.body);
  const page = await read();
  assert.match(page, /can&#39;t be read/);
  assert.equal(readBox(page), "");
  await save("Share nothing.");
  assert.equal(readBox(await read()), "Share nothing.");
});

test("trouble with KV leaves the Instructions as they were, and no key behind", async (t) => {
  const { save, read, finish, server, env, listKeys } = createInstructionsWebsite();
  await save("Ask me first.");
  await finish();
  const { context } = server;
  const { put } = env.OAUTH_KV;
  t.mock.method(console, "error", () => {});
  t.mock.method(env.OAUTH_KV, "put", async (/** @type {any[]} */ ...parts) => {
    await /** @type {Function} */ (put)(...parts);
    throw new Error("KV is down.");
  });
  assert.equal((await save("Something else.")).status, 400);
  assert.equal(readBox(await read()), "Ask me first.");
  assert.equal(listKeys().length, 2);
  assert.equal(findNextDueTime(context), context.now + LIMITS.keyRetryMs);
  context.now += LIMITS.keyRetryMs;
  await finish();
  assert.equal(listKeys().length, 1);
  assert.equal(readBox(await read()), "Ask me first.");
});

test("Instructions are plain text of a limited length, and only for the host for now", async () => {
  const { save, join, browse, submit, server } = createInstructionsWebsite();
  for (const text of ["x".repeat(LINK_LIMITS.instructionsLength + 1), "Hidden\u200b words"]) {
    assert.equal((await save(text)).status, 400);
  }
  const eve = join("Eve", "github:3");
  assert.equal((await browse(eve, "/instructions")).status, 400);
  assert.equal((await submit(eve, "/do/save-instructions", { text: "Hello" })).status, 400);
  assert.deepEqual(server.sql.exec("SELECT * FROM instructions").toArray(), []);
});
