import { readFileSync, readdirSync } from "node:fs";
import { checkMcpToolList, mcpObservations } from "@loadsheet/mcp";
import { H3 } from "nitro/h3";
import { describe, expect, test, vi } from "vite-plus/test";
import mcpScan from "../server/api/mcp.post.ts";
import {
  MCP_SIGN_IN_EVENTS,
  McpScanError,
  checkMcpUrl,
  countMcpEvent,
  parseMcpEvent,
  parseMcpScanInput,
  scanEvent,
  scanMcp,
} from "../server/utils/mcp.ts";

// The counter's D1 write, caught so a test can see every row it would insert.
const inserted = vi.hoisted(() => [] as unknown[]);
vi.mock("vite-hub/database", () => ({
  useDatabase: () => ({
    schema: { mcpCounters: { day: "day", event: "event", n: "n" } },
    db: {
      insert: () => ({
        values: (row: unknown) => {
          inserted.push(row);
          return { onConflictDoUpdate: async () => {} };
        },
      }),
    },
  }),
}));

vi.mock("vite-hub/rate-limit", () => ({ requireRateLimit: async () => {} }));

const fixture = (name: string): { initialize: unknown; tools: unknown[] } =>
  JSON.parse(
    readFileSync(
      new URL(`../../../packages/mcp/test/fixtures/${name}.json`, import.meta.url),
      "utf8",
    ),
  );

async function scanError(promise: Promise<unknown>): Promise<McpScanError> {
  const error = await promise.then(
    () => undefined,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(McpScanError);
  return error as McpScanError;
}

describe("a pasted tools/list", () => {
  for (const name of ["context7", "deepwiki", "nuxt"]) {
    test(`${name} gives the codes checkMcpToolList gives`, async () => {
      const list = fixture(name);
      const expected = checkMcpToolList(list);
      const result = await scanMcp(parseMcpScanInput({ toolList: list }));
      expect(result.diagnostics).toEqual(expected);
      expect(result.diagnostics.length).toBeGreaterThan(0);
      expect(result).toMatchObject({ source: "json", toolCount: list.tools.length });
      expect(result.ci).toBeUndefined();
      expect(result.matrix.tools.map((row) => row.tool)).toEqual(
        list.tools.map((tool) => (tool as { name: string }).name),
      );
    });
  }

  test("takes a JSON-RPC response, a bare tools array or a JSON string", async () => {
    const { tools } = fixture("deepwiki");
    const expected = checkMcpToolList({ tools }).map((d) => d.code);
    for (const toolList of [
      { jsonrpc: "2.0", id: 2, result: { tools } },
      tools,
      JSON.stringify({ tools }),
    ]) {
      const result = await scanMcp(parseMcpScanInput({ toolList }));
      expect(result.diagnostics.map((d) => d.code)).toEqual(expected);
    }
  });

  test("marks each client's cell with its worst severity and codes", async () => {
    const result = await scanMcp(
      parseMcpScanInput({ toolList: fixture("context7"), clients: ["codex", "claude-directory"] }),
    );
    expect(result.clients.map((c) => c.id)).toEqual(["codex", "claude-directory"]);
    for (const diagnostic of result.diagnostics) {
      if (!diagnostic.tool) continue;
      const row = result.matrix.tools.find((r) => r.tool === diagnostic.tool)!;
      for (const finding of diagnostic.findings) {
        expect(row.clients[finding.client]!.codes).toContain(diagnostic.code);
        expect(row.clients[finding.client]!.status).not.toBe("ok");
      }
    }
  });

  test("refuses what isn't a tools/list", async () => {
    expect((await scanError(scanMcp(parseMcpScanInput({ toolList: { hello: 1 } })))).code).toBe(
      "not-mcp",
    );
    expect(() => parseMcpScanInput({ toolList: [], clients: ["netscape"] })).toThrow(
      /Unknown client/,
    );
    expect(() => parseMcpScanInput({})).toThrow(McpScanError);
  });
});

describe("a session with calls", () => {
  const api = new H3().post("/api/mcp", mcpScan);
  const post = (body: unknown) =>
    api.fetch(
      new Request("https://loadsheet.dev/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  test.each([
    ["at the top", { url: "https://mcp.deepwiki.com/mcp", calls: [] }],
    ["in toolList", { toolList: { tools: [], calls: [] } }],
    ["in a toolList string", { toolList: JSON.stringify({ tools: [], calls: [] }) }],
    [
      "in a JSON-RPC toolList",
      { toolList: { jsonrpc: "2.0", id: 1, result: { tools: [], calls: [] } } },
    ],
  ])("gets 400 %s, and is never read", async (_where, body) => {
    const fetch = vi.spyOn(globalThis, "fetch");
    const response = await post(body);
    expect(response.status).toBe(400);
    const answer = (await response.json()) as { error: string; message: string };
    expect(answer.error).toBe("invalid-input");
    expect(answer.message).toMatch(/checked in your browser/);
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  test("a tools/list without calls still passes", () => {
    expect(parseMcpScanInput({ toolList: { tools: [] } })).toEqual({
      kind: "json",
      toolList: { tools: [] },
    });
  });
});

describe("a URL", () => {
  test.each([
    ["http://mcp.deepwiki.com/mcp", "not-https"],
    ["ftp://mcp.deepwiki.com/mcp", "invalid-url"],
    ["not a url", "invalid-url"],
    ["https://mcp.deepwiki.com:8443/mcp", "invalid-url"],
    ["https://user:pass@mcp.deepwiki.com/mcp", "invalid-url"],
    ["https://127.0.0.1/mcp", "private-host"],
    ["https://0x7f000001/mcp", "private-host"],
    ["https://[::1]/mcp", "private-host"],
    ["https://localhost/mcp", "private-host"],
    ["https://api.localhost./mcp", "private-host"],
    ["https://printer.local/mcp", "private-host"],
    ["https://mcp.corp.internal/mcp", "private-host"],
    ["https://intranet/mcp", "private-host"],
  ])("%s is refused as %s", (url, code) => {
    expect(() => checkMcpUrl(url)).toThrow(expect.objectContaining({ code }));
  });

  test("a public https URL passes", () => {
    expect(checkMcpUrl("https://mcp.deepwiki.com/mcp").href).toBe("https://mcp.deepwiki.com/mcp");
  });

  test("reads the server and returns the CI command", async () => {
    const list = fixture("deepwiki");
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      const message = JSON.parse(init?.body as string) as { id?: number; method: string };
      if (message.id === undefined) return new Response(null, { status: 202 });
      const result = message.method === "initialize" ? list.initialize : { tools: list.tools };
      return Response.json({ jsonrpc: "2.0", id: message.id, result });
    };
    const result = await scanMcp(parseMcpScanInput({ url: "https://mcp.deepwiki.com/mcp" }), {
      fetch,
    });
    expect(result.diagnostics).toEqual(
      checkMcpToolList(list, { url: "https://mcp.deepwiki.com/mcp" }),
    );
    expect(result).toMatchObject({
      source: "url",
      ci: "npx loadsheet mcp https://mcp.deepwiki.com/mcp",
      server: { name: "DeepWiki" },
    });
  });

  test.each([401, 403])(
    "a %i answer without an OAuth challenge asks for a token",
    async (status) => {
      const fetch = async () =>
        new Response(null, { status, headers: { "www-authenticate": 'Basic realm="api"' } });
      const url = "https://mcp.example.dev/mcp?team=a&b=c";
      const error = await scanError(scanMcp(parseMcpScanInput({ url }), { fetch }));
      expect(error).toMatchObject({ code: "auth-required", status: 401 });
      expect(error.auth).toEqual({
        command: `npx loadsheet mcp 'https://mcp.example.dev/mcp?team=a&b=c' --header "Authorization: Bearer $TOKEN"`,
        status,
        oauth: false,
      });
      expect(scanEvent(undefined, error)).toBe("auth-required");
    },
  );

  test.each([401, 403])("a %i answer with a Bearer challenge offers --login", async (status) => {
    const seen: string[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      seen.push(input instanceof Request ? input.url : input instanceof URL ? input.href : input);
      return new Response(null, {
        status,
        headers: {
          "www-authenticate":
            'Basic realm="x", Bearer resource_metadata="https://mcp.example.dev/.well-known/oauth-protected-resource/mcp"',
        },
      });
    };
    const url = "https://mcp.example.dev/mcp";
    const error = await scanError(scanMcp(parseMcpScanInput({ url }), { fetch }));
    expect(error.auth).toEqual({
      command: "npx loadsheet mcp https://mcp.example.dev/mcp --login",
      tokenCommand: `npx loadsheet mcp ${url} --header "Authorization: Bearer $TOKEN"`,
      status,
      oauth: true,
    });
    // The Worker reads the header only; the browser fetches the metadata.
    expect(seen).toEqual([url]);
  });

  test("a headerless 401 permits browser discovery without Worker discovery", async () => {
    const url = "https://mcp.example.dev/mcp";
    const seen: string[] = [];
    const fetch: typeof globalThis.fetch = async (input) => {
      seen.push(input instanceof Request ? input.url : input instanceof URL ? input.href : input);
      return new Response(null, { status: 401 });
    };
    const error = await scanError(scanMcp(parseMcpScanInput({ url }), { fetch }));
    expect(error.auth).toMatchObject({ oauth: true, status: 401 });
    expect(error.auth!.command).toMatch(/--login/);
    expect(error.auth!.tokenCommand).toMatch(/--header/);
    expect(seen).toEqual([url]);
  });

  test("a body past the byte budget is too-large", async () => {
    const tools = Array.from({ length: 50_000 }, (_, i) => ({
      name: `tool_${i}`,
      description: "x".repeat(100),
    }));
    const fetch: typeof globalThis.fetch = async (_url, init) => {
      const message = JSON.parse(init?.body as string) as { id?: number; method: string };
      if (message.id === undefined) return new Response(null, { status: 202 });
      const result = message.method === "initialize" ? {} : { tools };
      return Response.json({ jsonrpc: "2.0", id: message.id, result });
    };
    const error = await scanError(
      scanMcp(parseMcpScanInput({ url: "https://mcp.example.dev/mcp" }), { fetch }),
    );
    expect(error.code).toBe("too-large");
    expect(scanEvent(undefined, error)).toBe("error:too-large");
  });

  test("a redirect is not followed and the server is not-mcp", async () => {
    const fetch = async () =>
      new Response(null, { status: 302, headers: { location: "http://169.254.169.254/" } });
    const error = await scanError(
      scanMcp(parseMcpScanInput({ url: "https://mcp.example.dev/mcp" }), { fetch }),
    );
    expect(error.code).toBe("not-mcp");
    expect(error.message).toMatch(/redirects are not followed/);
  });
});

describe("sign-in counters", () => {
  test("take only an event name from the closed list", () => {
    for (const event of MCP_SIGN_IN_EVENTS) expect(parseMcpEvent({ event })).toBe(event);
    for (const body of [
      { event: "oauth-other" },
      { event: "scan-url" },
      { event: "oauth-done", url: "https://mcp.example.dev/mcp" },
      { event: "oauth-done", host: "mcp.example.dev" },
      { event: ["oauth-done"] },
      {},
      [],
      "oauth-done",
      null,
    ])
      expect(() => parseMcpEvent(body)).toThrow(expect.objectContaining({ code: "invalid-input" }));
  });

  test("store the day, the event name and a count, nothing else", async () => {
    inserted.length = 0;
    const pending: Promise<unknown>[] = [];
    const event = { waitUntil: (p: Promise<unknown>) => pending.push(p) };
    countMcpEvent(event as never, parseMcpEvent({ event: "oauth-done" }));
    await Promise.all(pending);
    expect(inserted).toEqual([
      { day: new Date().toISOString().slice(0, 10), event: "oauth-done", n: 1 },
    ]);
  });
});

describe("client ID metadata documents", () => {
  const dir = new URL("../public/oauth/", import.meta.url);
  const docs = readdirSync(dir).filter((name) => name.endsWith(".json"));

  test("both exist", () => {
    expect(docs.sort()).toEqual(["cli-client.json", "web-client.json"]);
  });

  test.each(docs)("%s parses and its client_id is its own URL", (name) => {
    const doc = JSON.parse(readFileSync(new URL(name, dir), "utf8"));
    expect(doc.client_id).toBe(`https://loadsheet.dev/oauth/${name}`);
    expect(doc).toMatchObject({
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
  });

  test("redirect to the page and to the CLI's loopback callback", () => {
    const read = (name: string) => JSON.parse(readFileSync(new URL(name, dir), "utf8"));
    expect(read("web-client.json").redirect_uris).toEqual(["https://loadsheet.dev/mcp"]);
    expect(read("cli-client.json").redirect_uris).toEqual([
      "http://127.0.0.1:33418/callback",
      "http://127.0.0.1/callback",
    ]);
  });
});

test("the docs list every client test", () => {
  const docs = readFileSync(new URL("../content/docs/reference/mcp.md", import.meta.url), "utf8")
    .split("## Tested in clients")[1]!
    .split("\n## ")[0]!;
  const rows = docs.split("\n").filter((line) => line.startsWith("| `"));
  expect(rows).toHaveLength(mcpObservations.length);
  for (const [index, observation] of mcpObservations.entries()) {
    const row = rows[index]!;
    expect(row).toContain(`\`${observation.rule}\``);
    expect(row).toContain(`${observation.version}, ${observation.date}`);
    expect(row).toContain(observation.outcome === "confirmed" ? "Confirmed" : "Not reproduced");
  }
});
