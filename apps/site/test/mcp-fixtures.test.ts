import { MCP_FIXTURE_SENTINEL, mcpFixtures } from "@loadsheet/mcp/fixtures";
import { describe, expect, test } from "vite-plus/test";
import { answerMcpFixture, findMcpFixture } from "../server/utils/mcp-fixtures.ts";

const URL_BASE = "https://loadsheet.dev/api/fixtures/mcp";

function post(path: string, body: unknown) {
  const [client = "", rule] = path.split("/");
  return answerMcpFixture(
    findMcpFixture(client, rule),
    new Request(`${URL_BASE}/${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

const rpc = (id: number, method: string, params?: object) => ({
  jsonrpc: "2.0",
  id,
  method,
  params,
});

describe("the fixture MCP server", () => {
  test("initialize negotiates the protocol version and names the server", async () => {
    const response = await post("control", rpc(1, "initialize", { protocolVersion: "2025-06-18" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(response.headers.get("mcp-session-id")).toBeNull();
    const { result } = await response.json();
    expect(result).toMatchObject({
      protocolVersion: "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "loadsheet-fixture" },
    });
    const unknown = await post("control", rpc(1, "initialize", { protocolVersion: "2099-01-01" }));
    expect((await unknown.json()).result.protocolVersion).toBe("2025-11-25");
  });

  test("tools/list serves the fixture's tools", async () => {
    const { result } = await (await post("vscode/tool-count", rpc(2, "tools/list"))).json();
    expect(result.tools).toEqual(mcpFixtures["vscode/tool-count"]!.server.tools);
    expect(result.tools).toHaveLength(129);
  });

  test("tools/call echoes the tool and its arguments", async () => {
    const response = await post(
      "copilot-studio/enum-as-string",
      rpc(3, "tools/call", { name: "probe_enum_as_string", arguments: { x: "1" } }),
    );
    const { result } = await response.json();
    expect(JSON.parse(result.content[0].text)).toEqual({
      tool: "probe_enum_as_string",
      arguments: { x: "1" },
    });
  });

  test("tools/call on a result probe returns the payload ending in the sentinel", async () => {
    const response = await post(
      "claude-code/error-result-truncated",
      rpc(4, "tools/call", { name: "probe_error_result_truncated", arguments: { x: 1 } }),
    );
    const { result } = await response.json();
    expect(result.isError).toBe(true);
    expect(result.content[0].text.endsWith(MCP_FIXTURE_SENTINEL)).toBe(true);
  });

  test("an unknown tool is a JSON-RPC error", async () => {
    const { error } = await (await post("control", rpc(5, "tools/call", { name: "nope" }))).json();
    expect(error.code).toBe(-32602);
  });

  test("a notification gets 202 and no body", async () => {
    const response = await post("control", { jsonrpc: "2.0", method: "notifications/initialized" });
    expect(response.status).toBe(202);
    expect(await response.text()).toBe("");
  });

  test("ping, batches and unknown methods", async () => {
    const response = await post("control", [
      rpc(6, "ping"),
      { jsonrpc: "2.0", method: "notifications/initialized" },
      rpc(7, "nope"),
    ]);
    const answers = await response.json();
    expect(answers).toEqual([
      { jsonrpc: "2.0", id: 6, result: {} },
      { jsonrpc: "2.0", id: 7, error: { code: -32601, message: "Method not found: nope." } },
    ]);
  });

  test("a body that isn't JSON is a parse error", async () => {
    const response = await post("control", "{");
    expect(response.status).toBe(400);
    expect((await response.json()).error.code).toBe(-32700);
  });

  test("GET and DELETE get 405 with Allow: POST", async () => {
    for (const method of ["GET", "DELETE"]) {
      const response = await answerMcpFixture(
        findMcpFixture("control"),
        new Request(`${URL_BASE}/control`, { method }),
      );
      expect(response.status, method).toBe(405);
      expect(response.headers.get("allow")).toBe("POST");
    }
  });

  test("an unknown client or rule is a 404", async () => {
    for (const path of ["nope/tool-count", "vscode/nope", "vscode/__proto__", "nope"]) {
      const response = await post(path, rpc(1, "initialize"));
      expect(response.status, path).toBe(404);
      expect(await response.json()).toMatchObject({ error: "not-found" });
    }
  });

  test("CORS lets a browser client call it without credentials", async () => {
    const response = await answerMcpFixture(
      findMcpFixture("control"),
      new Request(`${URL_BASE}/control`, { method: "OPTIONS" }),
    );
    expect(response.status).toBe(204);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(response.headers.get("access-control-allow-credentials")).toBeNull();
  });
});
