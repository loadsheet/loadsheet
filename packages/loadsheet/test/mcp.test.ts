import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer, type Server } from "node:http";
import { createServer as createTcpServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { checkMcpToolList, mcpReport, normalizeSession } from "@loadsheet/mcp";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { answerCauseTools } from "../../mcp/src/answers/causes.fixtures.ts";
import { MCP_SESSION_SENTINEL, mcpSessionFixtures } from "../../mcp/src/session-fixtures.ts";

// Runs the built CLI, so `pnpm build` comes first.
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const fixture = fileURLToPath(new URL("../../mcp/test/fixtures/deepwiki.json", import.meta.url));
const deepwiki = JSON.parse(readFileSync(fixture, "utf8")) as {
  initialize: unknown;
  tools: unknown[];
};

// Async, so the test's own HTTP server can answer while the CLI runs.
const run = (...args: string[]) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    execFile(
      process.execPath,
      [cli, "mcp", ...args],
      { encoding: "utf8" },
      (error, stdout, stderr) =>
        resolve({ status: error ? (error.code as number) : 0, stdout, stderr }),
    );
  });

const TOKEN = "s3cret-token-value";
const search = { name: "search", description: "Search docs", inputSchema: { type: "object" } };
let server: Server;
let base: string;
let scratch: string;
const seen: (string | undefined)[] = [];

beforeAll(async () => {
  scratch = await mkdtemp(join(tmpdir(), "loadsheet-mcp-"));
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      seen.push(req.headers.authorization);
      if (req.url?.startsWith("/private") && req.headers.authorization !== `Bearer ${TOKEN}`) {
        res.writeHead(401).end();
        return;
      }
      if (req.method !== "POST") {
        res.writeHead(204).end();
        return;
      }
      const message = JSON.parse(body) as { id?: number; method: string };
      if (message.id === undefined) {
        res.writeHead(202).end();
        return;
      }
      const result =
        message.method === "initialize"
          ? req.url === "/invalid-initialize"
            ? { instructions: 42 }
            : deepwiki.initialize
          : { tools: deepwiki.tools };
      res
        .writeHead(200, { "content-type": "application/json" })
        .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await rm(scratch, { recursive: true, force: true });
});

async function writeList(name: string, input: unknown): Promise<string> {
  const path = join(scratch, `${name}.json`);
  await writeFile(path, JSON.stringify(input));
  return path;
}

describe("loadsheet mcp", () => {
  it("--json on a tools/list file gives checkMcpToolList's diagnostics with the matrix", async () => {
    const result = await run(fixture, "--json");
    expect(result.stderr).toBe("");
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({ source: "json", toolCount: deepwiki.tools.length });
    expect(report.diagnostics).toEqual(checkMcpToolList(deepwiki as never));
    expect(report.matrix.tools).toHaveLength(deepwiki.tools.length);
    // Warnings alone don't fail a run.
    expect(result.status).toBe(0);
  });

  it("prints each warning with its fix and docs link", async () => {
    const result = await run(fixture);
    expect(result.stdout).toMatch(/^loadsheet@[^:]+: MCP server DeepWiki/u);
    expect(result.stdout).toContain("warn MCP0001 ask_wiki_question");
    expect(result.stdout).toContain("docs: https://loadsheet.dev/docs/reference/mcp#mcp0001");
  });

  it("--max-warnings fails the run when there are more warnings", async () => {
    expect((await run(fixture, "--max-warnings", "0")).status).toBe(1);
    expect((await run(fixture, "--max-warnings", "100")).status).toBe(0);
  });

  it("--client checks only the clients it names", async () => {
    const report = JSON.parse((await run(fixture, "--json", "--client", "codex")).stdout);
    expect(report.clients).toEqual([{ id: "codex", label: "Codex" }]);
  });

  it("fails CI on standard-harness breaks only when targeting that harness", async () => {
    const file = await writeList("copilot-studio", [
      {
        ...search,
        inputSchema: {
          type: "object",
          properties: { count: { type: "integer", exclusiveMinimum: 0 } },
        },
      },
    ]);
    const args = [file, "--client", "copilot-studio"];
    const unscoped = await run(...args);
    expect(unscoped.status).toBe(0);
    expect(unscoped.stdout).toContain("Copilot Studio's standard harness can break");
    const standard = await run(...args, "--copilot-studio-standard", "--json");
    expect(standard.status).toBe(1);
    expect(JSON.parse(standard.stdout)).toMatchObject({
      copilotStudioHarness: "standard",
      diagnostics: [{ code: "MCP0005", severity: "error" }],
    });
    expect((await run(file, "--client", "codex", "--copilot-studio-standard")).status).toBe(2);
  });

  it("reports ChatGPT confirmation as info without failing the warning gate", async () => {
    const file = await writeList("chatgpt", [search]);
    const args = [file, "--client", "chatgpt", "--max-warnings", "0"];
    const json = await run(...args, "--json");
    expect(json.status).toBe(0);
    expect(JSON.parse(json.stdout).diagnostics).toMatchObject([
      { code: "MCP0002", severity: "info", tool: "search", clients: ["chatgpt"] },
    ]);
    const text = await run(...args);
    expect(text.stdout).toContain("MCP0002 search: ChatGPT asks for confirmation");
  });

  it("does not fail on warning-level compatibility problems unless a limit is set", async () => {
    const file = await writeList("vscode", [
      { ...search, inputSchema: { type: "object", properties: { query: { type: "array" } } } },
    ]);
    const args = [file, "--client", "vscode"];
    const result = await run(...args);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("warn MCP0005 search");
    expect((await run(...args, "--max-warnings", "0")).status).toBe(1);
  });

  it("reads a running server and names only its origin", async () => {
    const result = await run(`${base}/mcp?key=abc`, "--json");
    expect(result.status).toBe(0);
    const report = JSON.parse(result.stdout);
    expect(report).toMatchObject({ source: "url", endpoint: base, server: { name: "DeepWiki" } });
    expect(result.stdout).not.toContain("key=abc");
  });

  it("sends --header and never prints its value", async () => {
    seen.length = 0;
    const result = await run(`${base}/private/mcp`, "--header", `Authorization: Bearer ${TOKEN}`);
    expect(result.status).toBe(0);
    expect(seen).toContain(`Bearer ${TOKEN}`);
    expect(result.stdout + result.stderr).not.toContain(TOKEN);
  });

  it.each([TOKEN, `${TOKEN} invalid: value`])(
    "does not print a rejected header",
    async (header) => {
      const result = await run(`${base}/mcp`, "--header", header);
      expect(result.status).toBe(2);
      expect(result.stdout).toBe("");
      expect(result.stderr).toContain('--header takes "Name: value"');
      expect(result.stderr).not.toContain(TOKEN);
    },
  );

  it("rejects malformed initialize metadata in a saved list with exit 2", async () => {
    const file = await writeList("invalid-initialize", {
      initialize: { instructions: 42 },
      tools: [search],
    });
    const result = await run(file, "--json");
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("`initialize.instructions` must be a string");
    expect(result.stderr).not.toMatch(/\n\s+at /u);
  });

  it("rejects malformed initialize metadata from a live server with exit 3", async () => {
    const result = await run(`${base}/invalid-initialize`, "--json");
    expect(result.status).toBe(3);
    expect(result.stdout).toBe("");
    expect(result.stderr.trim()).toBe(
      `Cannot read the MCP server at ${base}: \`initialize.instructions\` must be a string.`,
    );
  });

  it("exits 3 with the --login and --header hint when the server wants a token", async () => {
    const result = await run(`${base}/private/mcp`);
    expect(result.status).toBe(3);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(`Cannot read the MCP server at ${base}`);
    expect(result.stderr).toContain("sign in with --login, or pass one with");
    expect(result.stderr).toContain('--header "Authorization: Bearer $TOKEN"');
  });

  it.each([
    [[], "Expected one"],
    [["missing.json"], "no such file"],
    [[fixture, "--client", "nope"], "Unknown client nope"],
    [[fixture, "--max-warnings", "x"], "--max-warnings"],
    [[fixture, "--header", "A: b"], "--header is sent to a server"],
    [["https://example.com/mcp", "--header", "no colon"], "--header takes"],
    [[fixture, "--login"], "--login signs in to a server"],
    [["https://example.com/mcp", "--login", "--header", "authorization: Bearer x"], "--login gets"],
  ])("%j is a usage error, exit 2", async (args: string[], message: string) => {
    const result = await run(...args);
    expect(result.status).toBe(2);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain(message);
    expect(result.stderr).toContain("Usage: loadsheet mcp");
  });
});

const S = MCP_SESSION_SENTINEL;

/** Runs `loadsheet mcp <args>` with `input` on stdin. */
const runWithStdin = (args: string[], input: string) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve) => {
    const child = spawn(process.execPath, [cli, "mcp", ...args]);
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => (stderr += chunk));
    child.on("close", (status) => resolve({ status, stdout, stderr }));
    child.stdin.end(input);
  });

describe("loadsheet mcp with recorded calls", () => {
  const session = mcpSessionFixtures.orders;
  const { calls: _calls, ...listOnly } = session;
  const errors = checkMcpToolList(session as never).filter((d) => d.severity === "error").length;

  it("checks each recorded answer in a session file, and a client warning on one fails the run", async () => {
    const file = await writeList("session", session);
    const result = await run(file);
    expect(result.stderr).toBe("");
    // search_orders' answer has its paging keys only in structuredContent, which Codex drops.
    expect(result.status).toBe(1);
    expect((await run(await writeList("session-list", listOnly))).status).toBe(errors ? 1 : 0);
    expect((await run(file, "--max-warnings", "100")).status).toBe(1);
    const out = result.stdout;
    expect(out).toMatch(
      /\nbudget: 205 Claude tokens for the tools list at 2\.4 characters a token, plus 22 for the instructions\n/u,
    );
    expect(out).toMatch(
      /\n  tool +description +input +output +total\n  search_orders +30 +62 +47 +130\n  get_order +8 +30 +0 +75\n/u,
    );
    expect(out).toContain("output schemas: 47 tokens, outside the total");
    expect(out).toContain("advice on the tools list, info");
    expect(out).toContain(
      "  list/description-no-when get_order\n    The description never says when",
    );
    expect(out).toMatch(/\nanswers: 4 calls, \d+ Claude tokens, \d+ removable \(\d+%\)\n/u);
    expect(out).toMatch(
      /  search_orders \(call 1\): 281 tokens, 92 removable \(33%\)\n    causes: indent 61 \(22%\); null 16 \(6%\) in note; constant-column 15 \(5%\) in status\n/u,
    );
    expect(out).toContain("    answer/text-structured-mismatch: The text leaves out paging keys");
    expect(out).toMatch(
      /\n    warn codex\/structured-content-replaces-text search_orders at \/structuredContent\n      When Codex [^\n]+\n      fix: [^\n]+\n      source: https:\/\//u,
    );
    expect(out).toContain("  get_order (call 2), an error: 37 tokens");
    expect(out).toContain("    answer/raw-http-error: ");
    expect(out).not.toContain(S);
    expect(out).not.toContain("api.example.com");
  });

  it("--json carries the budget, the list advice and every answer", async () => {
    const result = await run(await writeList("session-json", session), "--json");
    expect(result.status).toBe(1);
    const report = JSON.parse(result.stdout);
    const expected = mcpReport(normalizeSession(session));
    expect(Object.keys(report)).toEqual(["source", ...Object.keys(expected)]);
    expect(report).toMatchObject({ source: "json" });
    expect(report.budget).toEqual(expected.budget);
    expect(report.advice).toEqual(expected.advice);
    expect(report.answers).toEqual(expected.answers);
    expect(report.answers).toHaveLength(4);
    expect(Object.keys(report.answers[0])).toEqual([
      "tool",
      "call",
      "isError",
      "chars",
      "tokens",
      "causes",
      "removable",
      "advice",
      "clientFindings",
    ]);
    expect(report).not.toHaveProperty("refused");
    expect(result.stdout).not.toContain(S);
  });

  it("rejects a call result that is a JSON-RPC error without quoting the server's text", async () => {
    const file = await writeList("session-rpc-error", {
      ...listOnly,
      calls: [
        {
          name: "get_order",
          arguments: { id: S },
          result: { jsonrpc: "2.0", id: 1, error: { code: -32603, message: `${S} failed` } },
        },
      ],
    });
    const result = await run(file);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(
      "calls[0].result: Expected a JSON-RPC tools/call result, got an error response -32603.",
    );
    expect(result.stderr).not.toContain(S);
  });

  it("does not quote a session file that isn't JSON", async () => {
    const path = join(scratch, "broken-session.json");
    await writeFile(path, `{"tools": [], "calls": [${S}`);
    const result = await run(path);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain("is not a tools/list or session: not valid JSON");
    expect(result.stderr).not.toContain(S);
  });
});

describe("loadsheet mcp --call", () => {
  const tools = [
    {
      name: "search_orders",
      description: "Use this to find orders by customer name.",
      annotations: { readOnlyHint: true },
      inputSchema: { type: "object", properties: { query: { type: "string" } } },
    },
    {
      name: "cancel_order",
      description: "Use this to cancel an order.",
      annotations: { readOnlyHint: false, destructiveHint: true },
      inputSchema: { type: "object", properties: { order: { type: "string" } } },
    },
    {
      name: "count_orders",
      description: "Use this to count orders.",
      inputSchema: { type: "object" },
    },
  ];
  const answer = {
    orders: [1, 2, 3].map((n) => ({ ref: `${S}-${n}`, status: "open", note: null })),
  };
  const called: { name: string; arguments: unknown }[] = [];
  let callServer: Server;
  let url: string;

  beforeAll(async () => {
    callServer = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        if (req.method !== "POST") return res.writeHead(204).end();
        const message = JSON.parse(body) as { id?: number; method: string; params?: any };
        if (message.id === undefined) return res.writeHead(202).end();
        if (message.method === "tools/call") called.push(message.params);
        const result =
          message.method === "initialize"
            ? { protocolVersion: "2025-06-18", serverInfo: { name: "orders", version: "1" } }
            : message.method === "tools/list"
              ? { tools }
              : { content: [{ type: "text", text: JSON.stringify(answer, null, 2) }] };
        res
          .writeHead(200, { "content-type": "application/json" })
          .end(JSON.stringify({ jsonrpc: "2.0", id: message.id, result }));
      });
    });
    await new Promise<void>((resolve) => callServer.listen(0, "127.0.0.1", resolve));
    url = `http://127.0.0.1:${(callServer.address() as AddressInfo).port}/mcp`;
  });

  afterAll(() => new Promise<void>((resolve) => callServer.close(() => resolve())));

  const samples = [
    { name: "search_orders", arguments: { query: S } },
    { name: "cancel_order", arguments: { order: S } },
    { name: "count_orders" },
    { name: "not_a_tool", arguments: { anything: S } },
  ];

  it("calls only the read-only tools and names every other one with its reason", async () => {
    called.length = 0;
    const file = await writeList("samples", samples);
    const result = await run(url, "--call", file);
    expect(result.stderr).toBe("");
    expect(called).toEqual([{ name: "search_orders", arguments: { query: S } }]);
    expect(result.stdout).toMatch(/\nanswers: 1 call, \d+ Claude tokens/u);
    expect(result.stdout).toMatch(/\n  search_orders \(call 1\): \d+ tokens, \d+ removable/u);
    expect(result.stdout).toContain(
      [
        "not called: 3 sample calls",
        "  cancel_order: not marked read-only (annotations.readOnlyHint is not true)",
        "  count_orders: not marked read-only (annotations.readOnlyHint is not true)",
        "  not_a_tool: not in tools/list",
      ].join("\n"),
    );
    expect(result.stdout + result.stderr).not.toContain(S);
    // The calls are info: the exit code is the one the list alone gets.
    expect(result.status).toBe((await run(url)).status);
  });

  it("--json adds the refused calls next to the answers", async () => {
    called.length = 0;
    const result = await run(url, "--call", await writeList("samples-json", samples), "--json");
    const report = JSON.parse(result.stdout);
    expect(report.answers).toMatchObject([{ tool: "search_orders", call: 0, isError: false }]);
    expect(report.answers[0].causes.map((cause: { cause: string }) => cause.cause)).toContain(
      "indent",
    );
    expect(report.refused).toEqual([
      { name: "cancel_order", reason: "not-read-only" },
      { name: "count_orders", reason: "not-read-only" },
      { name: "not_a_tool", reason: "not-listed" },
    ]);
    expect(result.stdout).not.toContain(S);
    expect(called).toHaveLength(1);
  });

  it.each([
    [[fixture, "--call", "samples.json"], "--call calls a server's tools"],
    [["URL", "--call", "missing-samples.json"], "no such file"],
  ])("%j is a usage error, exit 2", async (args: string[], message: string) => {
    const result = await run(...args.map((arg) => (arg === "URL" ? url : arg)));
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(message);
  });

  it.each([
    ["not JSON", `[{"name": "search_orders", "arguments": {"query": ${S}}}]`, "not valid JSON"],
    ["no array", JSON.stringify({ name: "search_orders" }), "expected an array"],
    ["no name", JSON.stringify([{ arguments: { query: S } }]), "entry 0 needs a string `name`"],
    ["bad arguments", JSON.stringify([{ name: "x", arguments: [S] }]), "entry 0's `arguments`"],
  ])("rejects samples with %s, exit 2, quoting none of them", async (_case, text, message) => {
    called.length = 0;
    const path = join(scratch, "bad-samples.json");
    await writeFile(path, text);
    const result = await run(url, "--call", path);
    expect(result.status).toBe(2);
    expect(result.stderr).toContain(message);
    expect(result.stderr).not.toContain(S);
    expect(called).toEqual([]);
  });
});

describe("loadsheet mcp check-result", () => {
  const uuids = ["3f2b9c1e-7a4d-4e8b-9c0f-1a2b3c4d5e6f", "8d7c6b5a-4e3f-4a1b-8c9d-0e1f2a3b4c5d"];
  const result = {
    content: [
      { type: "text", text: JSON.stringify({ name: S, ref: uuids[0], related: uuids }, null, 2) },
    ],
  };

  it("checks one result from stdin, skipping the UUID cause without --tools", async () => {
    const out = await runWithStdin(["check-result", "--tool", "lookup"], JSON.stringify(result));
    expect(out.stderr).toBe("");
    expect(out.status).toBe(0);
    expect(out.stdout).toMatch(
      /^loadsheet@[^:]+: answer of lookup, checked without the tools list\n/u,
    );
    expect(out.stdout).toMatch(/\nlookup: \d+ tokens, \d+ removable \(\d+%\)\n  causes: indent /u);
    expect(out.stdout).not.toContain("uuid");
    expect(out.stdout + out.stderr).not.toContain(S);
    expect(out.stdout).not.toContain(uuids[0]);
  });

  it("with --tools, counts UUIDs no listed tool takes back", async () => {
    const tools = await writeList("cause-tools", { tools: answerCauseTools });
    const args = ["check-result", "--tool", "lookup", "--tools", tools];
    const text = await runWithStdin(args, JSON.stringify(result));
    expect(text.status).toBe(0);
    expect(text.stdout).toMatch(/^loadsheet@[^:]+: answer of lookup\n/u);
    expect(text.stdout).toMatch(/causes: .*uuid \d+ \(\d+%\) in ref, related/u);
    expect(text.stdout).not.toContain(S);
    const json = await runWithStdin(
      [...args, "--json"],
      JSON.stringify({ jsonrpc: "2.0", id: 3, result }),
    );
    expect(json.status).toBe(0);
    const answer = JSON.parse(json.stdout);
    expect(answer).toMatchObject({ tool: "lookup", call: 0, isError: false });
    expect(answer.causes.map((cause: { cause: string }) => cause.cause)).toEqual(
      expect.arrayContaining(["uuid", "indent"]),
    );
    expect(json.stdout).not.toContain(S);
  });

  it("does not fail when blank blocks accompany matching JSON text", async () => {
    const paged = {
      content: [
        { type: "text", text: '{"hasMore":true}' },
        { type: "text", text: " \n\t" },
      ],
      structuredContent: { hasMore: true },
    };
    const out = await runWithStdin(
      ["check-result", "--tool", "lookup", "--json"],
      JSON.stringify(paged),
    );
    expect(out.stderr).toBe("");
    expect(out.status).toBe(0);
    expect(JSON.parse(out.stdout).clientFindings).toEqual([]);
  });

  it("exits 1 when a client check warns on the result, and prints it in full", async () => {
    const paged = { content: [{ type: "text", text: "{}" }], structuredContent: { hasMore: true } };
    const out = await runWithStdin(["check-result", "--tool", "lookup"], JSON.stringify(paged));
    expect(out.stderr).toBe("");
    expect(out.status).toBe(1);
    expect(out.stdout).toMatch(
      /\n  warn codex\/structured-content-replaces-text lookup at \/structuredContent\n    When Codex /u,
    );
    expect(out.stdout).toContain("    fix: ");
  });

  it("says when --tools doesn't list the tool", async () => {
    const tools = await writeList("cause-tools-other", { tools: answerCauseTools });
    const out = await runWithStdin(
      ["check-result", "--tool", "elsewhere", "--tools", tools],
      JSON.stringify(result),
    );
    expect(out.status).toBe(0);
    expect(out.stdout).toContain(`elsewhere is not in ${tools}.`);
  });

  it.each([
    [["--tool", "lookup"], "{not json " + S, "stdin is not a tools/call result: not valid JSON"],
    [
      ["--tool", "lookup"],
      JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000, message: S } }),
      "got an error response -32000.",
    ],
    [[], JSON.stringify(result), "--tool names the tool"],
    [["--tool", "lookup", "--client", "nope"], JSON.stringify(result), "Unknown client nope"],
    [["--tool", "lookup", "--tools", "missing.json"], JSON.stringify(result), "no such file"],
  ])("%j with bad input is a usage error, exit 2", async (args, input, message) => {
    const out = await runWithStdin(["check-result", ...args], input);
    expect(out.status).toBe(2);
    expect(out.stdout).toBe("");
    expect(out.stderr).toContain(message);
    expect(out.stderr).toContain("Usage: loadsheet mcp check-result");
    expect(out.stderr).not.toContain(S);
  });

  it("is listed in both helps", async () => {
    expect((await run("--help")).stdout).toContain("loadsheet mcp check-result --tool <name>");
    expect((await run("check-result", "--help")).stdout).toContain("--tools <file>");
  });
});

// A fake MCP server and authorization servers on loopback, where oauth.ts allows plain http.
// `/oauth/<as>/mcp` wants a token from the authorization server `/as/<as>`:
// `both` takes a client metadata URL and dynamic registration, `cimd` and `dcr` one each,
// `none` neither, and `deny` declines every sign-in.
describe("loadsheet mcp --login", () => {
  const ACCESS = "oauth-access-token-9f8e7d";
  const CLIENT_METADATA = "https://loadsheet.dev/oauth/cli-client.json";
  const issued = new Map<string, { challenge: string; clientId: string; redirectUri: string }>();
  const as = {
    authorize: [] as URLSearchParams[],
    token: [] as URLSearchParams[],
    registered: [] as { redirect_uris: string[] }[],
  };
  let oauth: Server;
  let origin: string;
  // The CLI's fixed callback port for these tests, through LOADSHEET_OAUTH_PORT: never 33418,
  // which a real sign-in on this machine may hold.
  let port: number;

  const metadata = (mode: string) => {
    const issuer = `${origin}/as/${mode}`;
    return {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      ...(mode === "both" || mode === "dcr" || mode === "deny" || mode === "noiss"
        ? { registration_endpoint: `${issuer}/register` }
        : {}),
      code_challenge_methods_supported: ["S256"],
      ...(mode === "both" || mode === "cimd"
        ? { client_id_metadata_document_supported: true }
        : {}),
      authorization_response_iss_parameter_supported: mode !== "noiss",
    };
  };

  beforeAll(async () => {
    oauth = createServer((req, res) => {
      let body = "";
      req.on("data", (chunk) => (body += chunk));
      req.on("end", () => {
        const url = new URL(req.url!, origin);
        const json = (status: number, value: unknown) =>
          res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
        let match = /^\/\.well-known\/oauth-protected-resource\/oauth\/(\w+)\/mcp$/u.exec(
          url.pathname,
        );
        if (match)
          return json(200, {
            resource: `${origin}/oauth/${match[1]}/mcp`,
            authorization_servers: [`${origin}/as/${match[1]}`],
          });
        match = /^\/\.well-known\/oauth-authorization-server\/as\/(\w+)$/u.exec(url.pathname);
        if (match) return json(200, metadata(match[1]!));
        match = /^\/as\/(\w+)\/(authorize|token|register)$/u.exec(url.pathname);
        if (match) {
          const [, mode, step] = match;
          if (step === "register") {
            const client = JSON.parse(body);
            as.registered.push(client);
            return json(201, { client_id: `dcr-${as.registered.length}`, ...client });
          }
          if (step === "authorize") {
            as.authorize.push(url.searchParams);
            const back = new URL(url.searchParams.get("redirect_uri")!);
            back.searchParams.set("state", url.searchParams.get("state")!);
            if (mode !== "noiss") back.searchParams.set("iss", `${origin}/as/${mode}`);
            if (mode === "deny") back.searchParams.set("error", "access_denied");
            else {
              const code = `code-${issued.size}`;
              issued.set(code, {
                challenge: url.searchParams.get("code_challenge")!,
                clientId: url.searchParams.get("client_id")!,
                redirectUri: back.origin + back.pathname,
              });
              back.searchParams.set("code", code);
            }
            return res.writeHead(302, { location: back.href }).end();
          }
          const form = new URLSearchParams(body);
          as.token.push(form);
          const grant = issued.get(form.get("code")!);
          const verifier = form.get("code_verifier") ?? "";
          const challenge = createHash("sha256").update(verifier).digest("base64url");
          if (!grant || grant.challenge !== challenge || grant.clientId !== form.get("client_id"))
            return json(400, { error: "invalid_grant" });
          return json(200, { access_token: ACCESS, token_type: "Bearer", expires_in: 3600 });
        }
        if (url.pathname === "/open/mcp" || url.pathname.startsWith("/oauth/")) {
          if (url.pathname !== "/open/mcp" && req.headers.authorization !== `Bearer ${ACCESS}`) {
            const prm = `${origin}/.well-known/oauth-protected-resource${url.pathname}`;
            return res
              .writeHead(401, { "www-authenticate": `Bearer resource_metadata="${prm}"` })
              .end();
          }
          if (req.method !== "POST") return res.writeHead(204).end();
          const message = JSON.parse(body) as { id?: number; method: string };
          if (message.id === undefined) return res.writeHead(202).end();
          const result =
            message.method === "initialize" ? deepwiki.initialize : { tools: deepwiki.tools };
          return json(200, { jsonrpc: "2.0", id: message.id, result });
        }
        res.writeHead(404).end();
      });
    });
    await new Promise<void>((resolve) => oauth.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(oauth.address() as AddressInfo).port}`;
    const probe = createTcpServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    port = (probe.address() as AddressInfo).port;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
  });

  afterAll(() => new Promise<void>((resolve) => oauth.close(() => resolve())));

  /** Runs the CLI and plays the browser: opens the sign-in URL it prints and follows the redirect. */
  function login(
    args: string[],
    env: Record<string, string | undefined> = {},
    beforeBrowse?: (authorizeUrl: string) => Promise<void>,
    visits = 1,
  ) {
    const childEnv: Record<string, string | undefined> = {
      ...process.env,
      BROWSER: "none",
      LOADSHEET_OAUTH_PORT: String(port),
      ...env,
    };
    for (const [name, value] of Object.entries(childEnv))
      if (value === undefined) delete childEnv[name];
    const child = spawn(process.execPath, [cli, "mcp", ...args, "--login"], {
      env: childEnv,
    });
    let stdout = "";
    let stderr = "";
    let page: Promise<string> | undefined;
    child.stdout.on("data", (chunk) => (stdout += chunk));
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
      const signIn = /in your browser: (\S+)\n/u.exec(stderr);
      if (signIn && !page)
        page = (async () => {
          await beforeBrowse?.(signIn[1]!);
          const authorize = await fetch(signIn[1]!, { redirect: "manual" });
          const location = authorize.headers.get("location")!;
          const pages: string[] = [];
          for (let visit = 0; visit < visits; visit++) {
            const callback = await fetch(location);
            pages.push(`${callback.status} ${await callback.text()}`);
          }
          return pages.join("\n");
        })();
    });
    return new Promise<{ status: number | null; stdout: string; stderr: string; page?: string }>(
      (resolve) =>
        child.on("close", async (status) =>
          resolve({ status, stdout, stderr, ...(page ? { page: await page } : {}) }),
        ),
    );
  }

  /** Holds the CLI's fixed callback port for the length of `body`. */
  async function withBusyPort<T>(body: () => Promise<T>): Promise<T> {
    const blocker = createTcpServer();
    await new Promise<void>((resolve, reject) => {
      blocker.once("error", reject);
      blocker.listen(port, "127.0.0.1", () => resolve());
    });
    try {
      return await body();
    } finally {
      await new Promise<void>((resolve) => blocker.close(() => resolve()));
    }
  }

  const reset = () => {
    as.authorize.length = 0;
    as.token.length = 0;
    as.registered.length = 0;
  };

  it("signs in with the client metadata URL on the fixed port and prints the report", async () => {
    reset();
    const result = await login([`${origin}/oauth/both/mcp`], {
      LOADSHEET_OAUTH_CLIENT_METADATA: undefined,
    });
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(
      /^loadsheet@[^:]+: MCP server DeepWiki [\d.]+ at http:\/\/127\.0\.0\.1:/u,
    );
    expect(result.stderr).toContain("Sign in to 127.0.0.1:");
    expect(result.page).toContain("200");
    expect(result.page).toContain("Signed in. You can close this tab");
    expect(result.stdout + result.stderr + result.page).not.toContain(ACCESS);
    expect(as.registered).toEqual([]);
    const [authorize] = as.authorize;
    expect(authorize?.get("client_id")).toBe(CLIENT_METADATA);
    expect(authorize?.get("redirect_uri")).toBe(`http://127.0.0.1:${port}/callback`);
    expect(authorize?.get("resource")).toBe(`${origin}/oauth/both/mcp`);
    expect(authorize?.get("code_challenge_method")).toBe("S256");
    const [token] = as.token;
    expect(token?.get("resource")).toBe(`${origin}/oauth/both/mcp`);
    expect(token?.get("code_verifier")).toMatch(/^[\w-]{43}$/u);
  });

  it("registers dynamically when the metadata URL is off, and --json stays pure", async () => {
    reset();
    const result = await login([`${origin}/oauth/both/mcp`, "--json"], {
      LOADSHEET_OAUTH_CLIENT_METADATA: "",
    });
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({
      source: "url",
      server: { name: "DeepWiki" },
    });
    expect(result.stdout + result.stderr).not.toContain(ACCESS);
    expect(as.registered).toMatchObject([{ redirect_uris: [`http://127.0.0.1:${port}/callback`] }]);
    expect(as.authorize[0]?.get("client_id")).toBe("dcr-1");
    expect(as.token[0]?.get("code_verifier")).toBeTruthy();
  });

  it("takes an ephemeral port and registers dynamically when the fixed port is busy", async () => {
    reset();
    const result = await withBusyPort(() =>
      login([`${origin}/oauth/both/mcp`], { LOADSHEET_OAUTH_CLIENT_METADATA: undefined }),
    );
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("MCP server DeepWiki");
    const redirect = as.authorize[0]?.get("redirect_uri");
    expect(redirect).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/callback$/u);
    expect(redirect).not.toContain(`:${port}/`);
    expect(as.registered).toMatchObject([{ redirect_uris: [redirect] }]);
  });

  it("keeps the client metadata URL on an ephemeral port when there is no registration", async () => {
    reset();
    const metadataUrl = "https://example.test/cli-client.json";
    const result = await withBusyPort(() =>
      login([`${origin}/oauth/cimd/mcp`, "--json"], {
        LOADSHEET_OAUTH_CLIENT_METADATA: metadataUrl,
      }),
    );
    expect(result.status).toBe(0);
    expect(JSON.parse(result.stdout).toolCount).toBe(deepwiki.tools.length);
    expect(as.authorize[0]?.get("client_id")).toBe(metadataUrl);
    expect(as.authorize[0]?.get("redirect_uri")).not.toContain(`:${port}/`);
  });

  it("exits 3 when the sign-in is declined", async () => {
    reset();
    const result = await login([`${origin}/oauth/deny/mcp`]);
    expect(result.status).toBe(3);
    expect(result.stdout).toBe("");
    expect(result.stderr).toContain("The sign-in was declined");
    expect(result.page).toContain("Sign-in failed");
    expect(as.token).toEqual([]);
  });

  it("names --header when the server offers no way to register", async () => {
    const result = await login([`${origin}/oauth/none/mcp`]);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain(`Cannot sign in to ${origin}`);
    expect(result.stderr).toContain('--header "Authorization: Bearer $TOKEN"');
    expect(result.stderr).not.toContain("in your browser");
  });

  it("just prints the report when the server needs no sign-in", async () => {
    reset();
    const result = await login([`${origin}/open/mcp`]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain("MCP server DeepWiki");
    expect(result.stderr).toBe("");
    expect(as.authorize).toEqual([]);
  });

  it("answers 404 to anything but GET /callback", async () => {
    const statuses: number[] = [];
    const result = await login([`${origin}/oauth/both/mcp`], {}, async (authorizeUrl) => {
      const callback = new URL(new URL(authorizeUrl).searchParams.get("redirect_uri")!);
      statuses.push((await fetch(new URL("/favicon.ico", callback))).status);
      statuses.push((await fetch(callback, { method: "POST" })).status);
    });
    expect(statuses).toEqual([404, 404]);
    expect(result.status).toBe(0);
  });

  it("answers a callback the browser loads twice with the same page", async () => {
    // Quiver's consent page fetches the callback, then navigates to it.
    reset();
    const result = await login([`${origin}/oauth/dcr/mcp`], {}, undefined, 2);
    expect(result.status).toBe(0);
    const pages = result.page!.split("\n").filter((line) => /^\d{3} /u.test(line));
    expect(pages).toHaveLength(2);
    for (const page of pages) expect(page).toMatch(/^200 .*Signed in\. You can close this tab/u);
    expect(as.token).toHaveLength(1);
    expect(as.authorize[0]?.get("redirect_uri")).toMatch(/\/callback$/u);
  });

  it("offers manual authentication without exchanging a code when the issuer is missing", async () => {
    reset();
    const result = await login([`${origin}/oauth/noiss/mcp`]);
    expect(result.status).toBe(3);
    expect(result.stderr).toContain("matching issuer (iss)");
    expect(result.stderr).toContain('--header "Authorization: Bearer $TOKEN"');
    expect(as.token).toEqual([]);
  });

  it("answers 400 to a callback with another state and keeps waiting for its own", async () => {
    reset();
    const forged: number[] = [];
    const result = await login([`${origin}/oauth/both/mcp`], {}, async (authorizeUrl) => {
      const callback = new URL(new URL(authorizeUrl).searchParams.get("redirect_uri")!);
      for (const query of ["error=access_denied&state=forged", "error=access_denied", "code=x"]) {
        const response = await fetch(`${callback.href}?${query}`);
        forged.push(response.status);
        await response.body?.cancel();
      }
    });
    expect(forged).toEqual([400, 400, 400]);
    expect(result.status).toBe(0);
    expect(result.page).toContain("Signed in. You can close this tab");
    expect(result.stdout).toContain("MCP server DeepWiki");
  });
});

describe("the browser opener", () => {
  it("passes the URL as one argument with no shell, so %NAME% stays literal", async () => {
    const { browserOpener } = await import("../src/mcp-login.ts");
    const url = "https://auth.example.com/%PATH%/authorize?a=1&b=%USERNAME%";
    expect(browserOpener(url, "win32")).toEqual(["rundll32", ["url.dll,FileProtocolHandler", url]]);
    expect(browserOpener(url, "darwin")).toEqual(["open", [url]]);
    expect(browserOpener(url, "linux")).toEqual(["xdg-open", [url]]);
  });
});
