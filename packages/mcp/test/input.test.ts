import { describe, expect, test } from "vite-plus/test";
import { checkMcpClientLimits, checkMcpToolResult, normalizeSession } from "../src/index.ts";

const tool = { name: "search", description: "Search.", inputSchema: { type: "object" } };
const rules = (input: unknown) =>
  checkMcpClientLimits(input, { clients: ["vscode"] }).map((finding) => finding.rule);

describe("tools/list input", () => {
  test("accepts a tools array, { tools }, { initialize, tools } and a JSON-RPC response", () => {
    const bare = { ...tool, description: undefined };
    const expected = ["vscode/missing-description"];
    expect(rules([bare])).toEqual(expected);
    expect(rules({ tools: [bare] })).toEqual(expected);
    expect(rules({ initialize: { serverInfo: { name: "x" } }, tools: [bare] })).toEqual(expected);
    expect(rules({ jsonrpc: "2.0", id: 2, result: { tools: [bare], nextCursor: "" } })).toEqual(
      expected,
    );
  });

  test("passes the initialize result to server rules", () => {
    const findings = checkMcpClientLimits(
      { initialize: { instructions: "i".repeat(5_000) }, tools: [tool] },
      { clients: ["claude-code"] },
    );
    expect(findings.map((finding) => finding.rule)).toContain("claude-code/instructions-length");
  });

  test("rejects input it does not recognize", () => {
    expect(() => checkMcpClientLimits({ result: { tools: [] } })).toThrow(TypeError);
    expect(() => checkMcpClientLimits("tools")).toThrow(TypeError);
    expect(() => checkMcpClientLimits(undefined)).toThrow(TypeError);
    expect(() => checkMcpClientLimits([{ description: "no name" }])).toThrow(/tools\[0\]/);
    expect(() => checkMcpClientLimits({ tools: [tool, { name: 3 }] })).toThrow(/tools\[1\]/);
  });

  test("rejects unknown clients", () => {
    expect(() => checkMcpClientLimits([tool], { clients: ["claude-desktop" as never] })).toThrow(
      /Unknown MCP client "claude-desktop"/,
    );
  });

  test("checks every client by default", () => {
    const clients = new Set(
      checkMcpClientLimits([{ name: "a/b" }]).map((finding) => finding.client),
    );
    expect([...clients].sort()).toEqual(
      ["chatgpt", "claude-directory", "codex", "gemini-cli", "vscode"].sort(),
    );
  });
});

describe("tools/call input", () => {
  test("accepts a result and a JSON-RPC response", () => {
    const result = { content: [{ type: "text", text: "x".repeat(150_001) }] };
    const rules = (input: unknown) =>
      checkMcpToolResult(input, { clients: ["claude"] }).map((finding) => finding.rule);
    expect(rules(result)).toEqual(["claude/result-size"]);
    expect(rules({ ...result, jsonrpc: "2.0" })).toEqual(["claude/result-size"]);
    expect(rules({ jsonrpc: "2.0", id: 1, result })).toEqual(["claude/result-size"]);
  });

  test("rejects input it does not recognize", () => {
    expect(() => checkMcpToolResult({ content: "text" })).toThrow(TypeError);
    expect(() => checkMcpToolResult([])).toThrow(TypeError);
    expect(() => checkMcpToolResult(null)).toThrow(TypeError);
  });

  test("rejects a JSON-RPC error response instead of passing it as an empty result", () => {
    const error = { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "Unknown tool" } };
    expect(() => checkMcpToolResult(error)).toThrow(
      "Expected a JSON-RPC tools/call result, got an error response -32602.",
    );
    // The server's error text can be private, and callers print this message.
    expect(() => normalizeSession({ ...error, error: { code: 1, message: "SECRET" } })).toThrow(
      /^(?!.*SECRET)/su,
    );
    expect(() => checkMcpClientLimits(error)).toThrow(/tools\/list result, got an error response/);
    expect(() => checkMcpToolResult({ jsonrpc: "2.0", id: 1 })).toThrow(TypeError);
  });
});

describe("session input", () => {
  const call = { name: "search", arguments: { q: "x" }, result: { content: [] } };

  test("accepts every tools/list shape, without calls", () => {
    const expected = { tools: [tool] };
    expect(normalizeSession([tool])).toEqual(expected);
    expect(normalizeSession({ tools: [tool] })).toEqual(expected);
    expect(normalizeSession({ jsonrpc: "2.0", id: 2, result: { tools: [tool] } })).toEqual(
      expected,
    );
    expect(normalizeSession({ initialize: { instructions: "i" }, tools: [tool] })).toEqual({
      initialize: { instructions: "i" },
      ...expected,
    });
  });

  test("reads calls and unwraps a JSON-RPC tools/call response", () => {
    const result = { content: [{ type: "text", text: "ok" }], isError: false };
    expect(
      normalizeSession({
        tools: [tool],
        calls: [call, { name: "search", result: { jsonrpc: "2.0", id: 3, result } }],
      }),
    ).toEqual({ tools: [tool], calls: [call, { name: "search", result }] });
    expect(normalizeSession({ tools: [tool], calls: [] })).toEqual({ tools: [tool], calls: [] });
  });

  test("names the call it rejects", () => {
    const session = (calls: unknown) => () => normalizeSession({ tools: [tool], calls });
    expect(session("calls")).toThrow("`calls` must be an array.");
    expect(session([call, { result: {} }])).toThrow(/calls\[1\] is not a tools\/call/);
    expect(session([{ ...call, arguments: ["x"] }])).toThrow(
      "calls[0].arguments must be an object.",
    );
    expect(session([{ name: "search", result: { content: "x" } }])).toThrow(
      /^calls\[0\]\.result: /,
    );
    expect(
      session([
        {
          name: "search",
          result: { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "No" } },
        },
      ]),
    ).toThrow(/calls\[0\]\.result: .*error response -32602/);
    expect(() => normalizeSession({ calls: [call] })).toThrow(TypeError);
  });
});
