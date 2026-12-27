import test from "node:test";
import assert from "node:assert/strict";
import { isFireUrl, sendAlert, sendWakeup } from "../worker/src/delivery.js";
import { openText, sealText } from "../worker/src/server-keys.js";

const SERVER_SECRET = "x".repeat(32);
const FIRE_URL = "https://api.anthropic.com/v1/claude_code/routines/trig_1/fire";

/** @param {{ owner?: string, fireUrl?: string }} [wakeup] */
const createWakeup = async ({ owner = "ada", fireUrl = FIRE_URL } = {}) => ({
  id: 1,
  personId: "ada",
  fireUrl,
  sealedKey: await sealText("key", { serverSecret: SERVER_SECRET, use: "wake-key", owner }),
  turnCode: "code",
});

/** @param {Response | Error} answer */
function createFetcher(answer) {
  /** @type {{ url: string, options: RequestInit }[]} */
  const sent = [];
  const fetcher = /** @type {typeof fetch} */ (
    async (url, options = {}) => {
      sent.push({ url: String(url), options });
      if (answer instanceof Error) throw answer;
      return answer;
    }
  );
  return { fetcher, sent };
}

test("only a Claude task's own address can be called", () => {
  assert.ok(isFireUrl(FIRE_URL));
  for (const url of [
    FIRE_URL.replace("https", "http"),
    FIRE_URL.replace("api.anthropic.com", "evil.example"),
    FIRE_URL.replace("api.anthropic.com", "api.anthropic.com@example.com"),
    FIRE_URL.replace("trig_1", "../../messages"),
    `${FIRE_URL}?a=b`,
    `${FIRE_URL}\n`,
    `https://evil.example/${FIRE_URL}`,
  ]) {
    assert.ok(!isFireUrl(url), url);
  }
});

test("a wake-up carries the key and the turn code, and follows no redirect", async () => {
  const { fetcher, sent } = createFetcher(Response.json({}));
  assert.equal(await sendWakeup(await createWakeup(), SERVER_SECRET, fetcher), "sent");
  const [{ url, options }] = sent;
  assert.equal(url, FIRE_URL);
  assert.equal(new Headers(options.headers).get("Authorization"), "Bearer key");
  assert.deepEqual(JSON.parse(String(options.body)), { text: "Turn code: code" });
  assert.equal(options.redirect, "manual");
});

test("a key saved for someone else, or an address changed in storage, is never used", async () => {
  const { fetcher, sent } = createFetcher(Response.json({}));
  for (const wakeup of [
    await createWakeup({ owner: "sam" }),
    await createWakeup({ fireUrl: "https://evil.example/fire" }),
  ]) {
    assert.equal(await sendWakeup(wakeup, SERVER_SECRET, fetcher), "refused");
  }
  assert.deepEqual(sent, []);
});

test("each answer to a wake-up leads to the right next step", async () => {
  /** @type {[Response | Error, unknown][]} */
  const cases = [
    [new Response("", { status: 401 }), "refused"],
    [new Response("", { status: 404 }), "refused"],
    [new Response(null, { status: 302 }), "refused"],
    [new Response("", { status: 500 }), "unclear"],
    [new Error("timed out"), "unclear"],
    [new Response("", { status: 429, headers: { "Retry-After": "30" } }), { retryAfterMs: 30_000 }],
    [new Response("", { status: 429 }), { retryAfterMs: null }],
    [
      new Response("", { status: 429, headers: { "Retry-After": "999999999" } }),
      { retryAfterMs: 86_400_000 },
    ],
  ];
  for (const [answer, expected] of cases) {
    const { fetcher } = createFetcher(answer);
    assert.deepEqual(await sendWakeup(await createWakeup(), SERVER_SECRET, fetcher), expected);
  }
});

test("an alert that isn't delivered is reported as such", async () => {
  const alert = { kind: /** @type {const} */ ("message"), channel: "topic" };
  assert.equal(await sendAlert(alert, createFetcher(new Response("")).fetcher), true);
  assert.equal(
    await sendAlert(alert, createFetcher(new Response("", { status: 429 })).fetcher),
    false,
  );
  assert.equal(await sendAlert(alert, createFetcher(new Error("offline")).fetcher), false);
});

test("sealed text opens only with the same secret, use and owner, and unchanged", async () => {
  const seal = {
    serverSecret: SERVER_SECRET,
    use: /** @type {const} */ ("wake-key"),
    owner: "ada",
  };
  const sealed = await sealText("key", seal);
  assert.ok(!Buffer.from(sealed, "base64url").includes("key"));
  assert.equal(await openText(sealed, seal), "key");
  assert.equal(await openText(sealed, { ...seal, serverSecret: "y".repeat(32) }), null);
  assert.equal(await openText(sealed, { ...seal, use: "sign-in" }), null);
  assert.equal(await openText(sealed, { ...seal, owner: "sam" }), null);
  const changed = Buffer.from(sealed, "base64url");
  changed[changed.length - 1] ^= 1;
  assert.equal(await openText(changed.toString("base64url"), seal), null);
  assert.equal(await openText("", seal), null);
  await assert.rejects(sealText("key", { ...seal, serverSecret: "short" }), /32 characters/);
});
