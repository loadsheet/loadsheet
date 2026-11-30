import { describe, expect, test } from "vite-plus/test";
import {
  WEB_CLIENT_URL,
  beginSignIn,
  countSignIn,
  finishSignIn,
  probeSignIn,
  type SignInEnv,
} from "../app/utils/mcpSignIn.ts";
import { SIGN_IN_KEY, takeSignIn } from "../app/utils/mcpSignInStore.ts";

const MCP = "https://mcp.example.com/mcp";
const ISSUER = "https://auth.example.com";
const PRM = "https://mcp.example.com/.well-known/oauth-protected-resource/mcp";
const TOKEN = "secret-access-token-0123456789";
const COMMAND = `npx loadsheet mcp ${MCP} --login`;
const SITE = "https://loadsheet.dev";
const PREVIEW = "http://localhost:4391";

const serverMetadata = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/token`,
  registration_endpoint: `${ISSUER}/register`,
  code_challenge_methods_supported: ["S256"],
  authorization_response_iss_parameter_supported: true,
};
const tools = [
  { name: "search", description: "Search the docs.", inputSchema: { type: "object" } },
];

const href = (input: RequestInfo | URL) =>
  input instanceof Request ? input.url : input instanceof URL ? input.href : input;

type Route = Response | ((init: RequestInit | undefined) => Response | Promise<Response>);

/** The MCP server and its authorization server, as the browser reaches them. Unknown URLs answer 404. */
function world(overrides: Record<string, Route | undefined> = {}) {
  const seen: string[] = [];
  const routes: Record<string, Route | undefined> = {
    [MCP]: (init) => {
      const message = JSON.parse(init?.body as string) as { id?: number; method: string };
      const auth = new Headers(init?.headers).get("authorization");
      if (auth !== `Bearer ${TOKEN}`)
        return new Response(null, {
          status: 401,
          headers: { "www-authenticate": `Bearer resource_metadata="${PRM}"` },
        });
      if (message.id === undefined) return new Response(null, { status: 202 });
      const result =
        message.method === "initialize"
          ? {
              protocolVersion: "2025-11-25",
              capabilities: { tools: {} },
              serverInfo: { name: "Example", version: "1.0.0" },
            }
          : { tools };
      return Response.json({ jsonrpc: "2.0", id: message.id, result });
    },
    [PRM]: Response.json({ resource: MCP, authorization_servers: [ISSUER] }),
    [`${ISSUER}/.well-known/oauth-authorization-server`]: Response.json(serverMetadata),
    [`${ISSUER}/register`]: Response.json({ client_id: "dcr-client" }, { status: 201 }),
    [`${ISSUER}/token`]: Response.json({ access_token: TOKEN, token_type: "Bearer" }),
    ...overrides,
  };
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = href(input);
    seen.push(url);
    const route = routes[url];
    if (route === undefined) return new Response("not found", { status: 404 });
    return typeof route === "function" ? route(init) : route.clone();
  };
  return { fetch, seen };
}

/** sessionStorage, recording every value written. */
function memoryStorage() {
  const items = new Map<string, string>();
  const written: string[] = [];
  const storage: SignInEnv["storage"] = {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => {
      written.push(value);
      items.set(key, value);
    },
    removeItem: (key) => void items.delete(key),
  };
  return { storage, items, written };
}

const corsBlocked = () => {
  throw new TypeError("Failed to fetch");
};

async function signedInFlow(origin: string, overrides: Record<string, Route | undefined> = {}) {
  const net = world(overrides);
  const mem = memoryStorage();
  const env = { origin, storage: mem.storage, fetch: net.fetch };
  const probe = await probeSignIn(MCP, env);
  if (probe.state !== "ready") throw new Error("expected ready");
  const begun = await beginSignIn(MCP, COMMAND, probe.discovery, env);
  if (begun.state !== "redirect") throw new Error("expected a redirect");
  return { net, mem, env, authorize: new URL(begun.url) };
}

describe("whether this browser can sign in", () => {
  test("is ready when CORS lets the requests through and the server takes dynamic registration", async () => {
    const net = world();
    const probe = await probeSignIn(MCP, {
      origin: PREVIEW,
      storage: memoryStorage().storage,
      fetch: net.fetch,
    });
    expect(probe.state).toBe("ready");
    // The 401's challenge led straight to the resource metadata, then the authorization server's.
    expect(net.seen).toEqual([MCP, PRM, `${ISSUER}/.well-known/oauth-authorization-server`]);
  });

  test("is blocked when CORS stops the initialize request", async () => {
    const net = world({ [MCP]: corsBlocked });
    const probe = await probeSignIn(MCP, {
      origin: SITE,
      storage: memoryStorage().storage,
      fetch: net.fetch,
    });
    expect(probe).toEqual({ state: "blocked" });
  });

  test("discovers well-known metadata after a headerless 401", async () => {
    const net = world({ [MCP]: () => new Response(null, { status: 401 }) });
    const env = { origin: SITE, storage: memoryStorage().storage, fetch: net.fetch };
    expect(await probeSignIn(MCP, env)).toMatchObject({ state: "ready" });
    expect(net.seen).toEqual([MCP, PRM, `${ISSUER}/.well-known/oauth-authorization-server`]);
  });

  test("is blocked when CORS stops the metadata requests", async () => {
    for (const blocked of [PRM, `${ISSUER}/.well-known/oauth-authorization-server`]) {
      const net = world({ [blocked]: corsBlocked });
      const probe = await probeSignIn(MCP, {
        origin: SITE,
        storage: memoryStorage().storage,
        fetch: net.fetch,
      });
      expect(probe).toEqual({ state: "blocked" });
    }
  });

  test("counts a client metadata URL only on https://loadsheet.dev", async () => {
    const cimdOnly = {
      [`${ISSUER}/.well-known/oauth-authorization-server`]: Response.json({
        ...serverMetadata,
        registration_endpoint: undefined,
        client_id_metadata_document_supported: true,
      }),
    };
    for (const [origin, state] of [
      [SITE, "ready"],
      [PREVIEW, "blocked"],
    ] as const) {
      const net = world(cimdOnly);
      const probe = await probeSignIn(MCP, {
        origin,
        storage: memoryStorage().storage,
        fetch: net.fetch,
      });
      expect(probe.state).toBe(state);
    }
  });
});

test("telemetry makes a POST without a referrer", async () => {
  const requests: Request[] = [];
  countSignIn("oauth-ready", async (input, init) => {
    requests.push(new Request(new URL(href(input), SITE), init));
    return new Response(null, { status: 204 });
  });
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request!.url).toBe(`${SITE}/api/mcp/event`);
  expect(request!.method).toBe("POST");
  expect(request!.referrerPolicy).toBe("no-referrer");
  expect(await request!.json()).toEqual({ event: "oauth-ready" });
});

describe("starting a sign-in", () => {
  const cimdAndDcr = {
    [`${ISSUER}/.well-known/oauth-authorization-server`]: Response.json({
      ...serverMetadata,
      client_id_metadata_document_supported: true,
    }),
  };

  test("on loadsheet.dev sends the web client's metadata URL and registers nothing", async () => {
    const { net, authorize } = await signedInFlow(SITE, cimdAndDcr);
    expect(authorize.searchParams.get("client_id")).toBe(WEB_CLIENT_URL);
    expect(authorize.searchParams.get("redirect_uri")).toBe("https://loadsheet.dev/mcp");
    expect(net.seen).not.toContain(`${ISSUER}/register`);
  });

  test("anywhere else registers dynamically with that origin's /mcp", async () => {
    const { net, authorize } = await signedInFlow(PREVIEW, cimdAndDcr);
    expect(authorize.searchParams.get("client_id")).toBe("dcr-client");
    expect(authorize.searchParams.get("redirect_uri")).toBe(`${PREVIEW}/mcp`);
    expect(net.seen).toContain(`${ISSUER}/register`);
  });

  test("keeps only the pending sign-in, under one key, for ten minutes", async () => {
    const before = Date.now();
    const { mem, authorize } = await signedInFlow(SITE);
    expect([...mem.items.keys()]).toEqual([SIGN_IN_KEY]);
    const stored = JSON.parse(mem.items.get(SIGN_IN_KEY)!);
    expect(Object.keys(stored).sort()).toEqual(["command", "expires", "pending", "url"]);
    expect(stored).toMatchObject({ url: MCP, command: COMMAND });
    expect(stored.pending.state).toBe(authorize.searchParams.get("state"));
    expect(stored.expires - before).toBeGreaterThanOrEqual(10 * 60_000);
    expect(stored.expires - Date.now()).toBeLessThanOrEqual(10 * 60_000);
    expect(mem.items.get(SIGN_IN_KEY)).not.toMatch(/access_token|accessToken|secret-access/);
  });

  test("is blocked when CORS stops the dynamic registration", async () => {
    const net = world({ [`${ISSUER}/register`]: corsBlocked });
    const mem = memoryStorage();
    const env = { origin: PREVIEW, storage: mem.storage, fetch: net.fetch };
    const probe = await probeSignIn(MCP, env);
    if (probe.state !== "ready") throw new Error("expected ready");
    expect(await beginSignIn(MCP, COMMAND, probe.discovery, env)).toEqual({ state: "blocked" });
    expect(mem.items.size).toBe(0);
  });
});

describe("coming back from the authorization server", () => {
  const state = (authorize: URL) => authorize.searchParams.get("state");
  const callback = (authorize: URL, extra: Record<string, string> = {}) =>
    new URLSearchParams({
      code: "the-code",
      state: authorize.searchParams.get("state")!,
      iss: ISSUER,
      ...extra,
    });

  test("deletes the pending sign-in before the code is exchanged", async () => {
    const { mem, net, authorize } = await signedInFlow(SITE);
    let storedAtExchange: string | null = "unset";
    const token = net.fetch;
    const fetch: typeof globalThis.fetch = (input, init) => {
      if (href(input) === `${ISSUER}/token`) storedAtExchange = mem.storage.getItem(SIGN_IN_KEY);
      return token(input, init);
    };
    const stored = takeSignIn(mem.storage, state(authorize))!;
    expect(mem.items.size).toBe(0);
    expect(takeSignIn(mem.storage, state(authorize))).toBeUndefined();
    const outcome = await finishSignIn(stored, callback(authorize), { fetch });
    expect(outcome.state).toBe("done");
    expect(storedAtExchange).toBeNull();
  });

  test("requires the actual issuer-specific callback when the issuer doesn't send iss", async () => {
    const { mem, net, authorize } = await signedInFlow(SITE, {
      [`${ISSUER}/.well-known/oauth-authorization-server`]: Response.json({
        ...serverMetadata,
        authorization_response_iss_parameter_supported: false,
        client_id_metadata_document_supported: true,
      }),
    });
    expect(authorize.searchParams.get("client_id")).toBe("dcr-client");
    const pending = takeSignIn(mem.storage, state(authorize))!;
    const params = new URLSearchParams({ code: "the-code", state: state(authorize)! });
    expect(await finishSignIn(pending, params, net, `${SITE}/mcp?${params}`)).toMatchObject({
      state: "ready",
    });
    expect(net.seen).not.toContain(`${ISSUER}/token`);
    const returned = new URL(authorize.searchParams.get("redirect_uri")!);
    for (const [name, value] of params) returned.searchParams.set(name, value);
    expect(await finishSignIn(pending, returned.searchParams, net, returned.href)).toMatchObject({
      state: "done",
    });
  });

  test("takes nothing for a callback with another state, and keeps a pending sign-in still valid", async () => {
    const { mem, authorize } = await signedInFlow(SITE);
    expect(takeSignIn(mem.storage, "forged")).toBeUndefined();
    expect(takeSignIn(mem.storage, null)).toBeUndefined();
    expect(mem.items.has(SIGN_IN_KEY)).toBe(true);
    expect(takeSignIn(mem.storage, state(authorize))?.url).toBe(MCP);

    const stale = await signedInFlow(SITE);
    const stored = JSON.parse(stale.mem.items.get(SIGN_IN_KEY)!);
    stale.mem.items.set(SIGN_IN_KEY, JSON.stringify({ ...stored, expires: Date.now() - 1 }));
    expect(takeSignIn(stale.mem.storage, "forged")).toBeUndefined();
    expect(stale.mem.items.size).toBe(0);
  });

  test("reads the server with the token in the tab, never through /api/mcp, and stores no token", async () => {
    const { mem, net, authorize } = await signedInFlow(SITE);
    const outcome = await finishSignIn(
      takeSignIn(mem.storage, state(authorize))!,
      callback(authorize),
      net,
    );
    if (outcome.state !== "done") throw new Error(`expected done, got ${outcome.state}`);
    expect(outcome.report).toMatchObject({
      signedIn: true,
      toolCount: 1,
      server: { name: "Example" },
    });
    expect(outcome.report.ci).toBeUndefined();
    for (const url of net.seen)
      expect(new URL(url).origin).toMatch(/^https:\/\/(mcp|auth)\.example\.com$/);
    expect(net.seen.some((url) => url.includes("/api/mcp") || url.includes("loadsheet.dev"))).toBe(
      false,
    );
    expect(mem.written.some((value) => value.includes(TOKEN))).toBe(false);
    expect(mem.items.size).toBe(0);
    expect(JSON.stringify(outcome)).not.toContain(TOKEN);
  });

  test("is blocked when CORS stops the token request", async () => {
    const { mem, net, authorize } = await signedInFlow(SITE);
    const stored = takeSignIn(mem.storage, state(authorize))!;
    const fetch: typeof globalThis.fetch = (input, init) =>
      href(input) === `${ISSUER}/token`
        ? Promise.reject(new TypeError("Failed to fetch"))
        : net.fetch(input, init);
    expect(await finishSignIn(stored, callback(authorize), { fetch })).toEqual({
      state: "blocked",
    });
  });

  test("is blocked when CORS stops the signed-in read", async () => {
    const { mem, net, authorize } = await signedInFlow(SITE);
    const stored = takeSignIn(mem.storage, state(authorize))!;
    const fetch: typeof globalThis.fetch = (input, init) =>
      href(input) === MCP
        ? Promise.reject(new TypeError("Failed to fetch"))
        : net.fetch(input, init);
    expect(await finishSignIn(stored, callback(authorize), { fetch })).toEqual({
      state: "blocked",
    });
  });

  test("goes back to ready with a short line when the sign-in was declined", async () => {
    const { mem, net, authorize } = await signedInFlow(SITE);
    const params = new URLSearchParams({
      error: "access_denied",
      state: authorize.searchParams.get("state")!,
    });
    expect(await finishSignIn(takeSignIn(mem.storage, state(authorize))!, params, net)).toEqual({
      state: "ready",
      message: "The sign-in was declined.",
    });
    expect(net.seen).not.toContain(`${ISSUER}/token`);
  });

  test("goes back to ready when the pending sign-in is past its ten minutes", async () => {
    const { mem, net, authorize } = await signedInFlow(SITE);
    const stored = { ...takeSignIn(mem.storage, state(authorize))!, expires: Date.now() - 1 };
    const outcome = await finishSignIn(stored, callback(authorize), net);
    expect(outcome.state).toBe("ready");
    expect(net.seen).not.toContain(`${ISSUER}/token`);
  });
});
