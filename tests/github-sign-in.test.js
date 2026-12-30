import test from "node:test";
import assert from "node:assert/strict";
import {
  beginGitHubSignIn,
  findGitHubAccount,
  finishGitHubSignIn,
} from "../worker/src/github-sign-in.js";
import { createTestWebsite } from "./test-website.js";

const ORIGIN = "https://inter-account-agents.example.com";
const NOW = Date.UTC(2027, 0, 4);
const { env } = createTestWebsite();

/** @param {any} user @returns {typeof fetch} */
const createGitHub = (user) => async (address) =>
  String(address).endsWith("/access_token")
    ? Response.json({ access_token: "token" })
    : Response.json(user);

/** @param {string} returnTo */
async function begin(returnTo = "/settings") {
  const { address, sealedAttempt } = await beginGitHubSignIn(env, {
    origin: ORIGIN,
    returnTo,
    purpose: "member",
    now: NOW,
  });
  const state = new URL(address).searchParams.get("state") ?? "";
  return {
    address,
    sealedAttempt,
    url: new URL(`${ORIGIN}/sign-in/callback?code=1&state=${state}`),
  };
}

test("someone is known by GitHub's lasting id, and goes back where they were", async () => {
  const { url, sealedAttempt, address } = await begin();
  const github = createGitHub({ id: 42, login: "sam" });
  assert.deepEqual(await finishGitHubSignIn(env, { url, sealedAttempt, now: NOW }, github), {
    signInId: "github:42",
    username: "sam",
    returnTo: "/settings",
    isForLink: false,
  });
  const query = new URL(address).searchParams;
  assert.equal(query.get("code_challenge_method"), "S256");
  assert.equal(query.get("scope"), null, "it asks for nothing but who they are");
});

test("a sign-in fails late, in another browser, or with another state", async () => {
  const { url, sealedAttempt } = await begin();
  const other = await begin();
  const github = createGitHub({ id: 42 });
  for (const attempt of [
    { url, sealedAttempt, now: NOW + 10 * 60_000 },
    { url, sealedAttempt: null, now: NOW },
    { url, sealedAttempt: "made-up", now: NOW },
    { url, sealedAttempt: other.sealedAttempt, now: NOW },
    { url: new URL(`${ORIGIN}/sign-in/callback?code=1`), sealedAttempt, now: NOW },
  ]) {
    await assert.rejects(finishGitHubSignIn(env, attempt, github), { code: "sign_in_failed" });
  }
});

test("an answer from GitHub without a proper id signs nobody in", async () => {
  const { url, sealedAttempt } = await begin();
  for (const user of [{}, null, { id: "1" }, { id: 0 }, { id: 1.5 }]) {
    await assert.rejects(
      finishGitHubSignIn(env, { url, sealedAttempt, now: NOW }, createGitHub(user)),
      { code: "github_failed" },
    );
  }
});

test("only a real person's username can be invited", async () => {
  const find = (/** @type {string} */ username, /** @type {any} */ user) =>
    findGitHubAccount(env, username, createGitHub(user));
  assert.equal((await find("sam", { id: 2, type: "User", login: "sam" })).signInId, "github:2");
  await assert.rejects(find("acme", { id: 3, type: "Organization" }), { code: "not_a_user" });
  for (const username of ["", "../user", "sam?x=1", "-sam", "s".repeat(40)]) {
    await assert.rejects(find(username, { id: 2, type: "User" }), { code: "bad_username" });
  }
});

test("a look-up that GitHub never answers says to try again", async () => {
  const fail = async () => {
    throw new Error("timed out");
  };
  await assert.rejects(findGitHubAccount(env, "sam", fail), { code: "github_failed" });
});
