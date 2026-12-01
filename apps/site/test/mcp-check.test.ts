import type { McpAuthDiscovery } from "@loadsheet/mcp";
import type { McpCheck } from "@loadsheet/ui";
import { describe, expect, test } from "vite-plus/test";
import { useMcpCheck, type McpCheckDeps, type SignInModule } from "../app/utils/mcpCheck.ts";
import type { SignInEvent } from "../app/utils/mcpSignIn.ts";
import { SIGN_IN_KEY, type StoredSignIn } from "../app/utils/mcpSignInStore.ts";

const MCP = "https://mcp.example.com/mcp";
const COMMAND = `npx loadsheet mcp ${MCP} --login`;
const TOKEN_COMMAND = `npx loadsheet mcp ${MCP} --header "Authorization: Bearer $TOKEN"`;
const discovery = { resource: MCP } as McpAuthDiscovery;
const needsSignIn = {
  status: 401,
  data: { error: "auth-required", command: COMMAND, status: 401, oauth: true },
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("restores the manual token command when well-known OAuth metadata is absent", async () => {
  const env = page(
    {
      scan: async () =>
        Promise.reject({
          ...needsSignIn,
          data: { ...needsSignIn.data, tokenCommand: TOKEN_COMMAND },
        }),
    },
    { probeSignIn: async () => ({ state: "no-oauth" }) },
  );
  const check = useMcpCheck(env.deps, "");
  await check.scan(MCP);
  await settle();
  expect(check.signIn.value).toBeUndefined();
  expect(check.error.value).toEqual({ code: "auth-required", status: 401, command: TOKEN_COMMAND });
});

test("keeps both CLI options when discovery after a headerless 401 is blocked", async () => {
  const env = page(
    {
      scan: async () =>
        Promise.reject({
          ...needsSignIn,
          data: { ...needsSignIn.data, tokenCommand: TOKEN_COMMAND },
        }),
    },
    { probeSignIn: async () => ({ state: "blocked" }) },
  );
  const check = useMcpCheck(env.deps, "");
  await check.scan(MCP);
  await settle();
  expect(check.signIn.value).toBe("blocked");
  expect(check.error.value).toMatchObject({ command: COMMAND, tokenCommand: TOKEN_COMMAND });
});

/** The page's surroundings: sessionStorage, the address bar, the sign-in chunk and the counter. */
function page(overrides: Partial<McpCheckDeps> = {}, module: Partial<SignInModule> = {}) {
  const items = new Map<string, string>();
  const queries: Record<string, string>[] = [];
  const counts: SignInEvent[] = [];
  const assigned: string[] = [];
  const signIn: SignInModule = {
    probeSignIn: async () => ({ state: "ready", discovery }),
    beginSignIn: async () => ({ state: "redirect", url: "https://auth.example.com/authorize" }),
    finishSignIn: async () => ({ state: "ready", message: "The sign-in was declined." }),
    countSignIn: (event) => void counts.push(event),
    signedInHeaders: () => undefined,
    ...module,
  };
  const deps: McpCheckDeps = {
    scan: async () => Promise.reject(needsSignIn),
    load: async () => signIn,
    local: () => import("../app/utils/mcpLocal.ts"),
    env: () => ({
      origin: "https://loadsheet.dev",
      storage: {
        getItem: (key) => items.get(key) ?? null,
        setItem: (key, value) => void items.set(key, value),
        removeItem: (key) => void items.delete(key),
      },
    }),
    replaceQuery: (query) => void queries.push(query),
    assign: (url) => void assigned.push(url),
    ...overrides,
  };
  return { deps, items, queries, counts, assigned };
}

function storeSignIn(
  items: Map<string, string>,
  state = "the-state",
  expires = Date.now() + 60_000,
) {
  const stored: StoredSignIn = {
    pending: { state } as StoredSignIn["pending"],
    url: MCP,
    command: COMMAND,
    expires,
  };
  items.set(SIGN_IN_KEY, JSON.stringify(stored));
}

describe("coming back from the authorization server", () => {
  test("takes the pending sign-in and clears the code before the sign-in chunk loads", () => {
    const loading = deferred<SignInModule>();
    const env = page({ load: () => loading.promise });
    storeSignIn(env.items);
    const check = useMcpCheck(env.deps, "");
    check.returned(new URLSearchParams({ code: "c", state: "the-state" }));
    expect(env.items.has(SIGN_IN_KEY)).toBe(false);
    expect(env.queries).toEqual([{ url: MCP }]);
    expect(check.url.value).toBe(MCP);
    expect(check.pending.value).toBe(true);
  });

  test("shows the CLI command when the sign-in chunk fails to load", async () => {
    const env = page({ load: () => Promise.reject(new Error("chunk load failed")) });
    storeSignIn(env.items);
    const check = useMcpCheck(env.deps, "");
    check.returned(new URLSearchParams({ code: "c", state: "the-state" }));
    await settle();
    expect(check.pending.value).toBe(false);
    expect(check.signIn.value).toBe("blocked");
    expect(check.error.value).toMatchObject({ code: "auth-required", command: COMMAND });
  });

  test("offers the manual token command, not CLI sign-in, after an issuer refusal", async () => {
    const message = "The callback didn't identify the expected issuer.";
    const env = page({}, { finishSignIn: async () => ({ state: "manual-token", message }) });
    storeSignIn(env.items);
    const stored = JSON.parse(env.items.get(SIGN_IN_KEY)!);
    env.items.set(SIGN_IN_KEY, JSON.stringify({ ...stored, tokenCommand: TOKEN_COMMAND }));
    const check = useMcpCheck(env.deps, "");
    check.returned(new URLSearchParams({ code: "c", state: "the-state" }));
    await settle();
    expect(check.signIn.value).toBeUndefined();
    expect(check.error.value).toEqual({ code: "auth-required", command: TOKEN_COMMAND, message });
  });

  test("ignores an error with another state: nothing declined, the pending sign-in kept", async () => {
    let loaded = 0;
    const env = page({
      load: async () => {
        loaded++;
        throw new Error("unused");
      },
    });
    storeSignIn(env.items);
    const check = useMcpCheck(env.deps, "");
    check.returned(new URLSearchParams({ error: "access_denied", state: "wrong" }));
    await settle();
    expect(env.items.has(SIGN_IN_KEY)).toBe(true);
    expect(env.queries).toEqual([{}]);
    expect(check.error.value).toBeUndefined();
    expect(check.signIn.value).toBeUndefined();
    expect(check.pending.value).toBe(false);
    expect(loaded).toBe(0);
  });

  test("treats blocked sessionStorage as no pending sign-in", () => {
    const env = page({
      env: () => {
        throw new DOMException("denied", "SecurityError");
      },
    });
    const check = useMcpCheck(env.deps, "");
    expect(() =>
      check.returned(new URLSearchParams({ code: "c", state: "the-state" })),
    ).not.toThrow();
    expect(env.queries).toEqual([{}]);
  });

  test("a check submitted during the exchange wins over its late result", async () => {
    const finishing = deferred<Awaited<ReturnType<SignInModule["finishSignIn"]>>>();
    const env = page(
      { scan: async () => ({ toolCount: 3 }) as McpCheck },
      { finishSignIn: () => finishing.promise },
    );
    storeSignIn(env.items);
    const check = useMcpCheck(env.deps, "");
    check.returned(new URLSearchParams({ code: "c", state: "the-state" }));
    await settle();
    await check.scan("https://other.example.com/mcp");
    finishing.resolve({ state: "done", report: { toolCount: 1, signedIn: true } as McpCheck });
    await settle();
    expect(check.url.value).toBe("https://other.example.com/mcp");
    expect(check.result.value).toEqual({ toolCount: 3 });
    expect(env.queries).toEqual([{ url: MCP }]);
    expect(env.counts).not.toContain("oauth-done");
  });
});

describe("a server that needs a sign-in", () => {
  test("is blocked, never stuck checking, when the sign-in chunk fails to load", async () => {
    const env = page({ load: () => Promise.reject(new Error("chunk load failed")) });
    const check = useMcpCheck(env.deps, "");
    await check.scan(MCP);
    await settle();
    expect(check.signIn.value).toBe("blocked");
  });

  test("is blocked, never a disabled button, when the chunk fails while starting", async () => {
    let loads = 0;
    const env = page();
    const load = env.deps.load;
    env.deps.load = () => (++loads > 1 ? Promise.reject(new Error("offline")) : load());
    const check = useMcpCheck(env.deps, "");
    await check.scan(MCP);
    await settle();
    expect(check.signIn.value).toBe("ready");
    await check.startSignIn();
    expect(check.signIn.value).toBe("blocked");
    expect(env.assigned).toEqual([]);
  });

  test("is blocked when sessionStorage can't be reached", async () => {
    const env = page({
      env: () => {
        throw new DOMException("denied", "SecurityError");
      },
    });
    const check = useMcpCheck(env.deps, "");
    await check.scan(MCP);
    await settle();
    expect(check.signIn.value).toBe("blocked");
  });

  test("a check submitted while the sign-in starts wins over the redirect", async () => {
    const beginning = deferred<Awaited<ReturnType<SignInModule["beginSignIn"]>>>();
    const env = page({}, { beginSignIn: () => beginning.promise });
    const check = useMcpCheck(env.deps, "");
    await check.scan(MCP);
    await settle();
    const starting = check.startSignIn();
    env.deps.scan = async () => ({ toolCount: 2 }) as McpCheck;
    await check.scan("https://other.example.com/mcp");
    beginning.resolve({ state: "redirect", url: "https://auth.example.com/authorize" });
    await starting;
    expect(env.assigned).toEqual([]);
    expect(check.url.value).toBe("https://other.example.com/mcp");
    expect(check.signIn.value).toBeUndefined();
  });

  test("goes back to ready when Back restores the page mid sign-in", async () => {
    const env = page({}, { beginSignIn: () => new Promise(() => {}) });
    const check = useMcpCheck(env.deps, "");
    await check.scan(MCP);
    await settle();
    void check.startSignIn();
    expect(check.signIn.value).toBe("signing-in");
    check.pageShown({ persisted: false });
    expect(check.signIn.value).toBe("signing-in");
    check.pageShown({ persisted: true });
    expect(check.signIn.value).toBe("ready");
  });
});

describe("the sign-in counters", () => {
  test("count oauth-ready once per server per page load", async () => {
    const env = page();
    const check = useMcpCheck(env.deps, "");
    await check.scan(MCP);
    await settle();
    await check.scan(MCP);
    await settle();
    expect(env.counts).toEqual(["oauth-ready"]);
  });

  test("count oauth-blocked once per server, and each server on its own", async () => {
    const env = page({}, { probeSignIn: async () => ({ state: "blocked" }) });
    const check = useMcpCheck(env.deps, "");
    for (const server of [MCP, MCP, "https://other.example.com/mcp"]) {
      await check.scan(server);
      await settle();
    }
    expect(env.counts).toEqual(["oauth-blocked", "oauth-blocked"]);
  });

  test("don't count oauth-ready again on the re-probe after a declined sign-in", async () => {
    const env = page();
    storeSignIn(env.items);
    const check = useMcpCheck(env.deps, "");
    check.returned(new URLSearchParams({ error: "access_denied", state: "the-state" }));
    await settle();
    await settle();
    expect(check.signIn.value).toBe("ready");
    expect(check.error.value?.message).toBe("The sign-in was declined.");
    expect(env.counts).toEqual(["oauth-failed"]);
  });
});
