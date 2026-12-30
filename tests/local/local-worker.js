import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { TasksClientExtension } from "@modelcontextprotocol/client/ext/tasks";
import { Miniflare, Response, convertV4MiniflareOptions } from "miniflare";
import { buildWorker } from "../../scripts/build-worker.js";
import { writeReceipt } from "../../worker/src/link/a2a-requests.js";
import { CARD_PATH, writeCard } from "../../worker/src/link/link-card.js";
import { openOwnKey } from "../../worker/src/link/own-system.js";

export const ORIGIN = "https://inter-account-agents.example.com";
const CLAUDE_CLIENT_ID = "https://claude.ai/oauth/test-client";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

/** The system that Sam links, and the key it signs with. */
export const openSystemKey = () => openOwnKey("s".repeat(32));
const readLinkedSystem = async () => ({
  name: "sams-system",
  address: "https://agents.example.org/a2a",
  publicKey: (await openSystemKey()).publicKey,
});

/** GitHub ids of the pretend accounts, by username. */
const GITHUB_USERS = new Map([
  ["ada", 1],
  ["sam", 2],
  ["stranger", 3],
  ["eve", 4],
]);

/** The real Worker in Cloudflare's own runtime, with every outside service played by the test. */
export async function startLocalWorker() {
  /** @type {{ key: string | null, text: string, path: string }[]} */
  const fired = [];
  /** Messages that arrived at Sam's system. @type {any[]} */
  const sentToSystem = [];
  /** @type {string[]} */
  const unexpected = [];
  /** Everything the Worker logged. @type {string[]} */
  const logged = [];

  /** @param {import("miniflare").Request} request */
  const answerOutside = async (request) => {
    const url = new URL(request.url);
    const key = request.headers.get("Authorization")?.replace("Bearer ", "") ?? null;
    if (url.href === CLAUDE_CLIENT_ID) {
      return Response.json({
        client_id: CLAUDE_CLIENT_ID,
        client_name: "Claude",
        redirect_uris: [CLAUDE_CALLBACK],
        token_endpoint_auth_method: "none",
      });
    }
    if (url.href === "https://claude.ai/oauth/local-client") {
      return Response.json({
        client_id: url.href,
        client_name: "Claude Code",
        redirect_uris: ["http://localhost/callback"],
        token_endpoint_auth_method: "none",
      });
    }
    if (url.href === "https://evil.example/client") {
      return Response.json({
        client_id: url.href,
        client_name: "Claude",
        redirect_uris: ["https://evil.example/callback"],
        token_endpoint_auth_method: "none",
      });
    }
    if (url.href === `https://agents.example.org${CARD_PATH}`) {
      return Response.json(writeCard(await readLinkedSystem()));
    }
    if (url.href === (await readLinkedSystem()).address) {
      const { id, params } = /** @type {any} */ (await request.json());
      sentToSystem.push(params.message);
      const { contextId } = params.message;
      return Response.json(writeReceipt(id, { receiptId: randomUUID(), contextId }));
    }
    if (url.hostname === "evil.example") return new Response("Not here", { status: 404 });
    if (url.href === "https://github.com/login/oauth/access_token") {
      const form = new URLSearchParams(await request.text());
      return Response.json({ access_token: `token-${form.get("code")}` });
    }
    if (url.href === "https://api.github.com/user") {
      const login = key?.replace("token-", "") ?? "";
      return Response.json({ id: GITHUB_USERS.get(login), type: "User", login });
    }
    if (url.hostname === "api.github.com" && url.pathname.startsWith("/users/")) {
      const login = url.pathname.slice("/users/".length);
      const id = GITHUB_USERS.get(login);
      return id === undefined
        ? Response.json({}, { status: 404 })
        : Response.json({ id, type: "User", login });
    }
    if (url.hostname === "api.anthropic.com") {
      const { text } = /** @type {{ text: string }} */ (await request.json());
      fired.push({ key, text, path: url.pathname });
      return Response.json({ type: "routine_fire" });
    }
    unexpected.push(url.href);
    return new Response("Not here", { status: 404 });
  };

  const folder = mkdtempSync(join(tmpdir(), "inter-account-agents-store-"));
  const worker = new Miniflare(
    convertV4MiniflareOptions({
      resourcePersistencePath: folder,
      modules: true,
      script: buildWorker().toString("utf8"),
      compatibilityDate: "2026-12-01",
      compatibilityFlags: ["nodejs_compat", "global_fetch_strictly_public"],
      durableObjects: { STORE: { className: "ServerStore", useSQLite: true } },
      kvNamespaces: ["OAUTH_KV"],
      versionMetadata: "VERSION",
      bindings: {
        HOST_GITHUB_ID: "1",
        HOST_NAME: "Ada",
        GITHUB_CLIENT_ID: "client",
        GITHUB_CLIENT_SECRET: "x".repeat(20),
        SERVER_SECRET: "x".repeat(32),
      },
      outboundService: answerOutside,
      handleStructuredLogs: ({ message }) => logged.push(message),
    }),
  );
  await worker.ready;

  /** @type {Send} */
  const send = (address, options) =>
    worker.dispatchFetch(new URL(address, ORIGIN).href, { redirect: "manual", ...options });

  return {
    send,
    fired,
    sentToSystem,
    unexpected,
    logged,
    /** The conversations that have a key in KV. */
    listKeys: async () => {
      const namespace = await worker.getKVNamespace("OAUTH_KV");
      const { keys } = await namespace.list({ prefix: "conversation-key:" });
      return keys.map(({ name }) => name.slice("conversation-key:".length));
    },
    /** Every byte the store has on disk, as a copy of the database would have it. */
    readDatabase: () =>
      readdirSync(folder, { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => readFileSync(join(entry.parentPath, entry.name), "latin1"))
        .join(""),
    stop: async () => {
      await worker.dispose();
      rmSync(folder, { recursive: true });
    },
    openBrowser: () => createBrowser(send),
  };
}

/** @typedef {(address: string | URL, options?: any) => ReturnType<Miniflare["dispatchFetch"]>} Send */
/** @typedef {ReturnType<typeof createBrowser>} Browser */

/**
 * A browser that keeps cookies and can sign in with a pretend GitHub account.
 * @param {Send} send
 */
function createBrowser(send) {
  /** @type {Map<string, string>} */
  const cookies = new Map();

  /**
   * @param {string} address
   * @param {any} [options]
   */
  const visit = async (address, { headers = {}, ...options } = {}) => {
    const response = await send(address, {
      ...options,
      headers: {
        ...headers,
        Cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join("; "),
      },
    });
    for (const cookie of response.headers.getSetCookie()) {
      const [pair] = cookie.split(";");
      const equals = pair.indexOf("=");
      if (/Max-Age=0/i.test(cookie)) cookies.delete(pair.slice(0, equals));
      else cookies.set(pair.slice(0, equals), pair.slice(equals + 1));
    }
    return response;
  };

  /**
   * @param {string} address
   * @param {Record<string, string>} fields
   */
  const submit = (address, fields) =>
    visit(address, {
      method: "POST",
      body: new URLSearchParams(fields).toString(),
      headers: { Origin: ORIGIN, "Content-Type": "application/x-www-form-urlencoded" },
    });

  /** @param {string} username @param {string} [path] */
  const signIn = async (username, path = "/sign-in") => {
    const start = await visit(path);
    const state = new URL(start.headers.get("Location") ?? "").searchParams.get("state") ?? "";
    return visit(`/sign-in/callback?${new URLSearchParams({ code: username, state })}`);
  };

  /**
   * Opens the page that asks whether to let an app in, as the app would.
   * @param {string} doorPath
   * @param {{ clientId?: string, redirectUri?: string }} [client]
   */
  const openConsent = async (
    doorPath,
    { clientId = CLAUDE_CLIENT_ID, redirectUri = CLAUDE_CALLBACK } = {},
  ) => {
    const verifier = randomBytes(32).toString("base64url");
    const query = new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: redirectUri,
      state: "app-state",
      scope: "conversations offline_access",
      resource: ORIGIN + doorPath,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
    });
    const page = await visit(`/authorize?${query}`);
    const html = await page.text();
    const handle = /name="handle" value="([^"]+)"/.exec(html)?.[1] ?? "";
    const policy = page.headers.get("Content-Security-Policy") ?? "";
    return { status: page.status, policy, html, handle, verifier, clientId, redirectUri };
  };

  /**
   * Goes through the whole sign-in an app would, and gives its answer from the token endpoint.
   * @param {string} doorPath
   * @param {{ clientId?: string, redirectUri?: string }} [client]
   */
  const authorize = async (doorPath, client) => {
    const { status, html, handle, verifier, clientId, redirectUri } = await openConsent(
      doorPath,
      client,
    );
    if (handle === "") return { status, html, tokens: null, allowed: null };
    const allowed = await submit("/authorize", { handle, decision: "approve" });
    const [, address = ""] = /^0;url=(.+)$/.exec(allowed.headers.get("Refresh") ?? "") ?? [];
    const code = new URL(address).searchParams.get("code") ?? "";
    const exchanged = await send("/oauth/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        client_id: clientId,
        redirect_uri: redirectUri,
        code_verifier: verifier,
        resource: ORIGIN + doorPath,
      }).toString(),
    });
    const tokens = /** @type {{ access_token: string, refresh_token: string }} */ (
      await exchanged.json()
    );
    return { status: exchanged.status, html, tokens, allowed };
  };

  return { visit, submit, signIn, openConsent, authorize };
}

/**
 * Connects an MCP client the way Claude would.
 * @param {Send} send
 * @param {string} doorPath
 * @param {string} token
 * @param {{ answerForm?: (message: string) => any, isOldApp?: boolean, canWait?: boolean }} [app]
 */
export async function connectClaude(send, doorPath, token, app = {}) {
  const { answerForm, isOldApp = false, canWait = false } = app;
  const tasks = new TasksClientExtension();
  const client = new Client(
    { name: "test", version: "1" },
    {
      extensions: canWait ? [tasks] : [],
      capabilities: answerForm === undefined ? {} : { elicitation: { form: {} } },
      versionNegotiation: { mode: isOldApp ? "legacy" : "auto" },
    },
  );
  if (answerForm !== undefined) {
    client.setRequestHandler("elicitation/create", async (request) =>
      answerForm(request.params.message),
    );
  }
  await client.connect(
    new StreamableHTTPClientTransport(new URL(ORIGIN + doorPath), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
      fetch: /** @type {any} */ (
        async (/** @type {string | URL} */ address, /** @type {any} */ options) => {
          const response = await send(address, {
            method: options?.method,
            headers: Object.fromEntries(new Headers(options?.headers)),
            body: options?.body,
          });
          return response;
        }
      ),
    }),
  );
  return {
    instructions: client.getInstructions() ?? "",
    listTools: async () => (await client.listTools()).tools.map(({ name }) => name),
    /** @param {string} tool */
    readDescription: async (tool) =>
      (await client.listTools()).tools.find(({ name }) => name === tool)?.description ?? "",
    /**
     * @param {string} name
     * @param {Record<string, unknown>} [input]
     * @returns {Promise<any>}
     */
    call: async (name, input = {}) => {
      const result = await client.callTool({ name, arguments: input });
      const [first] = /** @type {{ text: string }[]} */ (result.content);
      return JSON.parse(first.text);
    },
    /**
     * Calls a tool that keeps its chat waiting, and gives the task that its app then checks.
     * @param {string} name
     * @param {Record<string, unknown>} input
     */
    startTask: async (name, input) => {
      const outcome = await tasks.callTool({ name, arguments: input });
      if (outcome.kind !== "task") throw new Error("The tool answered at once.");
      return outcome.task;
    },
    /** @param {string} id */
    checkTask: (id) => tasks.get(id),
    close: () => client.close(),
  };
}
