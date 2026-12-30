import test from "node:test";
import assert from "node:assert/strict";
import {
  INVITATION_COOKIE,
  JOIN_COOKIE,
  SESSION_COOKIE,
  SIGN_IN_COOKIE,
} from "../worker/src/cookies.js";
import { tidyUp } from "../worker/src/core/housekeeping.js";
import { askToJoin, readJoinLink, readJoinStatus } from "../worker/src/core/join-requests.js";
import { DAY_MS, LIMITS } from "../worker/src/core/limits.js";
import { acceptPrivacy, findPersonBySignIn } from "../worker/src/core/people.js";
import { suggestAfterOverview } from "../worker/src/doors/next-steps.js";
import { createTestServer, finishSetup } from "./test-server.js";
import { PUBLIC_FILES, answerRequest, createTestWebsite } from "./test-website.js";

const ORIGIN = "https://inter-account-agents.example.com";
const SAM = { signInId: "github:2", username: "sam" };

/** @param {ReturnType<typeof createTestServer>} server */
const makeLink = (server) => server.run(server.ada, "page", "makeJoinLink").token;

/** @param {ReturnType<typeof createTestServer>} server */
const listRequests = (server) => server.run(server.ada, "page", "readOverview").joinRequests;

/** Sam has asked to join with a link from Ada. */
function createRequest() {
  const server = createTestServer();
  const token = makeLink(server);
  const answer = askToJoin(server.context, { token, ...SAM });
  assert.ok(answer.isWaiting);
  return { server, token, statusToken: answer.statusToken, request: listRequests(server)[0] };
}

/**
 * A browser that keeps cookies, in front of a server whose pretend GitHub always names `user`.
 * @param {{ id: number, login: string }} user
 */
function createVisitor(user) {
  const website = createTestWebsite();
  /** @type {Map<string, string>} */
  const cookies = new Map();
  const visit = async (/** @type {string} */ path) => {
    const Cookie = [...cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    const response = await answerRequest(
      new Request(ORIGIN + path, { headers: { Cookie } }),
      website.env,
      {
        now: website.server.context.now,
        fetcher: async (address) =>
          Response.json(
            String(address).endsWith("/access_token") ? { access_token: "token" } : user,
          ),
        executionContext: {},
        publicFiles: PUBLIC_FILES,
      },
    );
    for (const cookie of response.headers.getSetCookie()) {
      const [name, value] = cookie.split(";")[0].split("=");
      if (value === "") cookies.delete(name);
      else cookies.set(name, value);
    }
    return response;
  };
  /** Goes to GitHub and back, from the address of a sign-in button. */
  const signIn = async (path = "/sign-in") => {
    const address = new URL((await visit(path)).headers.get("Location") ?? "");
    return visit(`/sign-in/callback?code=1&state=${address.searchParams.get("state")}`);
  };
  return { ...website, cookies, visit, signIn };
}

test("a link makes one request, and lets nobody in", () => {
  const { server, token, request } = createRequest();
  assert.equal(request.username, "sam");
  assert.deepEqual(askToJoin(server.context, { token, signInId: "github:3", username: "eve" }), {
    isWaiting: false,
    state: "gone",
  });
  assert.equal(listRequests(server).length, 1);
  assert.deepEqual(server.sql.exec("SELECT * FROM people WHERE is_host = 0").toArray(), []);
});

test("someone who asks again keeps their request, and leaves the second link for someone else", () => {
  const { server, statusToken, request } = createRequest();
  const second = makeLink(server);
  const again = askToJoin(server.context, { token: second, ...SAM, username: "sam-new" });
  assert.ok(again.isWaiting);
  assert.deepEqual(listRequests(server), [{ ...request, username: "sam-new" }]);
  assert.equal(readJoinLink(server.context, second), "live");
  assert.equal(readJoinStatus(server.context, statusToken), null, "only the newest browser");
  assert.equal(readJoinStatus(server.context, again.statusToken)?.status, "waiting");
});

test("a link stops working when it is old, cancelled, or the server is off", () => {
  const server = createTestServer();
  const [old, cancelled] = [makeLink(server), makeLink(server)];
  const [, { id: linkId }] = server.run(server.ada, "page", "listJoinLinks");
  server.run(server.ada, "page", "cancelJoinLink", { linkId });
  const states = [old, cancelled].map((token) => readJoinLink(server.context, token));
  assert.deepEqual(states.sort(), ["gone", "live"]);
  const live = readJoinLink(server.context, old) === "live" ? old : cancelled;

  server.run(server.ada, "page", "setServerPaused", { isPaused: true });
  assert.deepEqual(askToJoin(server.context, { token: live, ...SAM }), {
    isWaiting: false,
    state: "server_paused",
  });
  server.run(server.ada, "page", "setServerPaused", { isPaused: false });
  assert.equal(readJoinLink(server.context, live), "live", "it wasn't used up");

  server.passTime(LIMITS.joinLinkMs);
  assert.deepEqual(askToJoin(server.context, { token: live, ...SAM }), {
    isWaiting: false,
    state: "gone",
  });
});

test("the host's yes invites the account that asked, whatever name GitHub knows it by later", () => {
  const { server, statusToken, request } = createRequest();
  const input = { requestId: request.id, name: "Sam", signInId: "github:9", username: "eve" };
  server.run(server.ada, "page", "approveJoinRequest", input);
  const [sam] = server.sql.exec("SELECT * FROM people WHERE is_host = 0").toArray();
  assert.equal(sam.sign_in_id, SAM.signInId);
  assert.equal(sam.status, "invited", "they still have to accept who can read their messages");
  assert.deepEqual(listRequests(server), []);
  assert.equal(readJoinStatus(server.context, statusToken)?.status, "approved");
});

test("only the host, and only on the website, handles links and requests", () => {
  const { server, request } = createRequest();
  const eve = server.invite("Eve", "github:3");
  for (const [name, input] of /** @type {const} */ ([
    ["makeJoinLink", undefined],
    ["listJoinLinks", undefined],
    ["cancelJoinLink", { linkId: "any" }],
    ["approveJoinRequest", { requestId: request.id, name: "Sam" }],
    ["declineJoinRequest", { requestId: request.id }],
  ])) {
    assert.equal(server.refuse(eve, "page", name, input), "host_only", name);
    assert.equal(server.refuse(server.ada, "chat", name, input), "not_allowed", name);
    assert.equal(server.refuse(server.ada, "background", name, input), "not_allowed", name);
  }
  assert.deepEqual(server.run(eve, "page", "readOverview").joinRequests, []);
});

test("a declined request is deleted at once, and can't be approved after", () => {
  const { server, statusToken, request } = createRequest();
  server.run(server.ada, "page", "declineJoinRequest", { requestId: request.id });
  assert.deepEqual(server.sql.exec("SELECT * FROM join_requests").toArray(), []);
  assert.equal(readJoinStatus(server.context, statusToken), null);
  const input = { requestId: request.id, name: "Sam" };
  assert.equal(server.refuse(server.ada, "page", "approveJoinRequest", input), "request_gone");
});

test("links and requests that are too old are deleted, and an old request can't be approved", () => {
  const { server, request } = createRequest();
  makeLink(server);
  server.passTime(LIMITS.joinRequestMs);
  const input = { requestId: request.id, name: "Sam" };
  assert.equal(server.refuse(server.ada, "page", "approveJoinRequest", input), "request_gone");
  tidyUp(server.context);
  for (const table of ["join_links", "join_requests"]) {
    assert.deepEqual(server.sql.exec(`SELECT * FROM ${table}`).toArray(), [], table);
  }
});

test("a request goes when its person joins or is removed, and the host hears it is someone removed", () => {
  const { server, request } = createRequest();
  server.run(server.ada, "page", "approveJoinRequest", { requestId: request.id, name: "Sam" });
  const sam = server.join(SAM.signInId);
  assert.deepEqual(server.sql.exec("SELECT * FROM join_requests").toArray(), []);
  server.run(server.ada, "page", "removePerson", { personId: sam });
  assert.ok(askToJoin(server.context, { token: makeLink(server), ...SAM }).isWaiting);
  assert.equal(listRequests(server)[0].wasRemoved, true);
});

test("links and requests are kept without their secrets, and the log without usernames", () => {
  const { server, token, statusToken } = createRequest();
  const kept = JSON.stringify(
    ["join_links", "join_requests", "log"].map((table) =>
      server.sql.exec(`SELECT * FROM ${table}`).toArray(),
    ),
  );
  assert.ok(!kept.includes(token) && !kept.includes(statusToken));
  assert.doesNotMatch(JSON.stringify(server.sql.exec("SELECT * FROM log").toArray()), /sam/);
});

test("a host can have only so many links open", () => {
  const server = createTestServer();
  for (let count = 0; count < LIMITS.maxJoinLinks; count += 1) makeLink(server);
  assert.equal(server.refuse(server.ada, "page", "makeJoinLink"), "too_many_links");
  server.passTime(LIMITS.joinLinkMs + DAY_MS);
  makeLink(server);
});

test("a friend goes from the link to joining, with a next step on every page", async () => {
  const { server, browse, submit, ada, cookies, visit, signIn } = createVisitor({
    id: 2,
    login: "sam",
  });
  const made = await (await submit(ada, "/do/make-join-link", {})).text();
  const link = new URL(/Ask to join here: (\S+?)<\/div>/.exec(made)?.[1] ?? "");
  const opened = await (await visit(link.pathname + link.search)).text();
  await visit(link.pathname + link.search);
  assert.match(opened, /account number, and when you asked/);

  const asked = await signIn();
  assert.equal(asked.headers.get("Location"), "/join");
  assert.deepEqual([...cookies.keys()], [JOIN_COOKIE], "asking signs nobody in");
  assert.match(asked.headers.getSetCookie()[0], /Max-Age=604800; Secure; HttpOnly; SameSite=Lax/);
  const waiting = await visit("/join");
  assert.equal(waiting.headers.get("Refresh"), "30");
  assert.match(await waiting.text(), /Ada has your request[^]*My GitHub username is sam/);

  const people = await (await browse(ada, "/people")).text();
  assert.match(people, /Say yes only if the person you invited told you[^]*github\.com\/sam/);
  const requestId = /name="requestId" value="([^"]+)"/.exec(people)?.[1] ?? "";
  await submit(ada, "/do/approve-join-request", { requestId, name: "Sam" });
  const approved = await visit("/join");
  assert.equal(approved.headers.get("Refresh"), null);
  assert.match(await approved.text(), /You(&#39;|')re in[^]*href="\/sign-in\?returnTo=\/setup"/);

  const signedIn = await signIn("/sign-in?returnTo=/setup");
  assert.equal(signedIn.headers.get("Location"), "/setup");
  assert.deepEqual([...cookies.keys()], [SESSION_COOKIE]);
  assert.match(await (await visit("/setup")).text(), /Before you join, Sam/);
  assert.equal(server.run(server.ada, "page", "listEveryone").length, 2);
});

test("the host sees that nothing was sent to someone they let in, and what to send", async () => {
  const website = createTestWebsite(async () =>
    Response.json({ id: 3, type: "User", login: "eve" }),
  );
  const { server, ada, browse, submit } = website;
  const readRow = async (/** @type {string} */ name) => {
    const page = await (await browse(ada, "/people")).text();
    const everyone = page.slice(page.indexOf('id="everyone"'));
    return everyone.split("<li>").find((row) => row.trimStart().startsWith(name)) ?? "";
  };
  const message = /Copy this message and send it to (Sam|Eve)[^]*paste this: [^]*docs\/join\.md/;

  const checked = await submit(ada, "/do/find-person", { username: "eve", name: "Eve" });
  assert.match(await checked.text(), /Nothing is sent to them/);
  const invited = await submit(ada, "/do/invite-person", { username: "eve", name: "Eve" });
  assert.equal(invited.headers.get("Location"), "/people#everyone");
  askToJoin(server.context, { token: makeLink(server), ...SAM });
  await submit(ada, "/do/approve-join-request", {
    requestId: listRequests(server)[0].id,
    name: "Sam",
  });
  for (const name of ["Eve", "Sam"]) {
    const row = await readRow(name);
    assert.match(row, new RegExp(`${name} hasn(&#39;|')t joined yet. Nothing was sent to them`));
    assert.equal(message.exec(row)?.[1], name);
  }

  const eve = findPersonBySignIn(server.context, "github:3");
  acceptPrivacy(server.context, { personId: eve?.id ?? "", via: "page" });
  assert.doesNotMatch(await readRow("Eve"), /joined yet|Copy this message/);
  assert.match(await readRow("Sam"), message);
});

test("a link opens the front page, with a way to ask in place of signing in", async () => {
  const { server, browse } = createTestWebsite();
  const path = `/join?link=${makeLink(server)}`;
  const response = await browse(null, path);
  const linked = await response.text();
  const front = await (await browse(null, "/")).text();
  const readSections = (/** @type {string} */ page) =>
    page.slice(page.indexOf("<section>")).replace(/class="refresh" href="[^"]*"/, "");
  assert.equal(readSections(linked), readSections(front));
  assert.equal(/<h1>.*<\/h1>/.exec(linked)?.[0], /<h1>.*<\/h1>/.exec(front)?.[0]);
  assert.match(linked, /Share my GitHub username/);
  const start = linked.slice(0, linked.indexOf("<section>"));
  assert.match(start, /can technically read everything on it/, "they know before they ask");
  assert.doesNotMatch(linked, />Sign in with GitHub</);
});

test("a link's token is nowhere on its page, so no link, script, or picture of it can pass it on", async () => {
  const { server, browse } = createTestWebsite();
  const token = makeLink(server);
  const response = await browse(null, `/join?link=${token}`);
  assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
  const page = await response.text();
  assert.ok(!page.includes(token));
  assert.match(page, /<script/, "it has text to copy");
  assert.doesNotMatch(page, /<form/, "no-referrer would stop a form from working");
});

test("a link that can't be used now keeps its token from other pages too", async () => {
  const { server, browse } = createTestWebsite();
  const path = `/join?link=${makeLink(server)}`;
  server.run(server.ada, "page", "setServerPaused", { isPaused: true });
  const response = await browse(null, path);
  assert.equal(response.status, 503, "the link works again once the server is on");
  assert.equal(response.headers.get("Referrer-Policy"), "no-referrer");
  assert.doesNotMatch(await response.text(), /<form/, "no-referrer would stop a form from working");
});

test("an invitation survives looking around, and canceling at GitHub", async () => {
  const { server, visit, signIn, cookies } = createVisitor({ id: 2, login: "sam" });
  const token = makeLink(server);
  const opened = await visit(`/join?link=${token}`);
  assert.match(opened.headers.getSetCookie()[0], /Max-Age=259200; Secure; HttpOnly; SameSite=Lax/);
  assert.match(await (await visit("/")).text(), /Share my GitHub username/);

  await visit("/sign-in");
  const canceled = await visit("/sign-in/callback?error=access_denied");
  assert.match(await canceled.text(), /href="\/sign-in">Sign in again/);
  assert.equal((await signIn()).headers.get("Location"), "/join");
  assert.deepEqual([...cookies.keys()], [JOIN_COOKIE]);
  assert.equal(listRequests(server).length, 1);
});

test("someone who asked finds their request again, however they come back", async () => {
  const { server, visit, signIn, cookies } = createVisitor({ id: 2, login: "sam" });
  const link = `/join?link=${makeLink(server)}`;
  await visit(link);
  await signIn();
  for (const path of [link, "/setup"]) {
    assert.equal((await visit(path)).headers.get("Location"), "/join", path);
  }
  assert.match(await (await visit("/")).text(), /href="\/join">See my request/);

  cookies.clear();
  const elsewhere = await (await visit(link)).text();
  assert.match(elsewhere, /no longer works[^]*href="\/sign-in\?returnTo=\/setup"/);
  assert.equal((await signIn()).headers.get("Location"), "/join");
  assert.match(await (await visit("/join")).text(), /Ada has your request/);
  assert.equal(listRequests(server).length, 1);

  server.run(server.ada, "page", "declineJoinRequest", { requestId: listRequests(server)[0].id });
  assert.match(await (await visit("/join")).text(), /no longer waiting/);
  assert.match(await (await visit("/")).text(), /How do you want to connect/);
});

test("a link tells someone signed in that it isn't for them, and stays unused", async () => {
  const { server, browse, ada, inviteOnly } = createTestWebsite();
  const token = makeLink(server);
  const opened = await browse(ada, `/join?link=${token}`);
  assert.equal(opened.headers.get("Location"), "/join", "the address keeps no token");
  assert.match(await (await browse(ada, "/join")).text(), /already joined[^]*private window/);
  const eve = inviteOnly("Eve", "github:3");
  assert.equal((await browse(eve, `/join?link=${token}`)).headers.get("Location"), "/setup");
  assert.equal(readJoinLink(server.context, token), "live");
});

test("a stranger without a link that works gets nowhere, and learns nothing", async () => {
  const { visit, signIn, server, cookies } = createVisitor({ id: 2, login: "sam" });
  const refused = await (await signIn()).text();
  assert.match(refused, /That GitHub account isn(&#39;|')t invited here/);
  for (const path of ["/join?link=guess", "/join?link="]) {
    const page = await visit(path);
    assert.equal(page.status, 404);
    assert.doesNotMatch(await page.text(), /Ada/);
  }
  cookies.set(INVITATION_COOKIE, "guess");
  assert.match(await (await visit("/")).text(), /How do you want to connect/);
  assert.match(await (await signIn()).text(), /This link no longer works[^]*someone else may have/);
  assert.equal((await visit("/join")).headers.get("Location"), "/");
  assert.deepEqual([...cookies.keys()], [SIGN_IN_COOKIE, INVITATION_COOKIE]);
  assert.deepEqual(listRequests(server), []);
});

test("someone already invited signs in as usual, and leaves the link unused", async () => {
  const { server, visit, signIn, cookies } = createVisitor({ id: 2, login: "sam" });
  server.invite("Sam", SAM.signInId);
  const token = makeLink(server);
  await visit(`/join?link=${token}`);
  await signIn();
  assert.deepEqual([...cookies.keys()], [SESSION_COOKIE]);
  assert.equal(readJoinLink(server.context, token), "live");
});

test("opening an address never approves, declines, makes, or cancels", async () => {
  const { server, visit, cookies, ada } = createVisitor({ id: 2, login: "sam" });
  askToJoin(server.context, { token: makeLink(server), ...SAM });
  const [{ id: requestId }] = listRequests(server);
  cookies.set(SESSION_COOKIE, ada.token);
  for (const name of ["approve-join-request", "decline-join-request", "make-join-link"]) {
    await visit(`/do/${name}?requestId=${requestId}&name=Sam`);
  }
  assert.equal(listRequests(server).length, 1);
  assert.deepEqual(server.run(server.ada, "page", "listJoinLinks"), []);
});

test("the host's Claude says who is asking, and leaves the answer to the host", () => {
  const { server } = createRequest();
  finishSetup(server, server.ada);
  const next = suggestAfterOverview(server.run(server.ada, "chat", "readOverview"), ORIGIN);
  assert.match(next, /asked to join[^]*only they can let them in[^]*\/people/);
  assert.doesNotMatch(next, /sam/, "someone else's words are never in an instruction");
});
