import { mcpReport, normalizeSession } from "@loadsheet/mcp";
import { MCP_FIXTURE_SENTINEL, mcpFixtures } from "@loadsheet/mcp/fixtures";
import { describe, expect, test } from "vite-plus/test";
import { answerMcpFixture, findMcpFixture } from "../server/utils/mcp-fixtures.ts";

const URL_BASE = "https://loadsheet.dev/api/fixtures/mcp";

function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const [client = "", rule] = path.split("/");
  return answerMcpFixture(
    findMcpFixture(client, rule),
    new Request(`${URL_BASE}/${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        ...headers,
      },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

/** Posts `text` as a stream of 1 KiB chunks, so the request has no Content-Length. */
function postStream(text: string) {
  const bytes = new TextEncoder().encode(text);
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) return controller.close();
      controller.enqueue(bytes.slice(offset, (offset += 1024)));
    },
  });
  const request = new Request(`${URL_BASE}/control`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body,
    duplex: "half",
  } as RequestInit);
  expect(request.headers.get("content-length")).toBeNull();
  return answerMcpFixture(findMcpFixture("control"), request);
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

  test("the answers fixture's read-only tool answers with what the answer checks count", async () => {
    const reply = async (message: object) => (await (await post("answers", message)).json()).result;
    const initialize = await reply(rpc(1, "initialize"));
    const { tools } = await reply(rpc(2, "tools/list"));
    const search = tools.find((tool: { name: string }) => tool.name === "search_orders");
    expect(search.annotations.readOnlyHint).toBe(true);
    const args = { query: "demo" };
    const answer = await reply(rpc(3, "tools/call", { name: "search_orders", arguments: args }));
    expect(answer.isError).toBeUndefined();
    const session = {
      initialize,
      tools,
      calls: [{ name: "search_orders", arguments: args, result: answer }],
    };
    const [checked] = mcpReport(normalizeSession(session)).answers;
    expect(checked!.causes.map((cause) => cause.cause).sort()).toEqual([
      "constant-column",
      "indent",
      "null",
      "uuid",
    ]);
  });

  test("the answers fixture's other tool isn't read-only and answers with a tool error", async () => {
    const { result: list } = await (await post("answers", rpc(1, "tools/list"))).json();
    const cancel = list.tools.find((tool: { name: string }) => tool.name === "cancel_order");
    expect(cancel.annotations.readOnlyHint).not.toBe(true);
    const response = await post(
      "answers",
      rpc(2, "tools/call", { name: "cancel_order", arguments: { order_number: 1001 } }),
    );
    const { result } = await response.json();
    expect(result.isError).toBe(true);
    expect(result.content[0].type).toBe("text");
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

  test("batches work only on 2025-03-26, the default without the version header", async () => {
    const batch = [
      rpc(6, "ping"),
      { jsonrpc: "2.0", method: "notifications/initialized" },
      rpc(7, "nope"),
    ];
    const expected = [
      { jsonrpc: "2.0", id: 6, result: {} },
      { jsonrpc: "2.0", id: 7, error: { code: -32601, message: "Method not found: nope." } },
    ];
    expect(await (await post("control", batch)).json()).toEqual(expected);
    const legacy = await post("control", batch, { "mcp-protocol-version": "2025-03-26" });
    expect(await legacy.json()).toEqual(expected);
    for (const version of ["2025-06-18", "2025-11-25"]) {
      const response = await post("control", batch, { "mcp-protocol-version": version });
      expect(response.status, version).toBe(400);
      expect((await response.json()).error, version).toEqual({
        code: -32600,
        message: "Batches are not supported.",
      });
    }
  });

  test("a batch holds at most 10 messages and one result probe call", async () => {
    const pings = Array.from({ length: 11 }, (_, i) => rpc(i, "ping"));
    expect((await post("control", pings)).status).toBe(400);
    const call = (id: number) =>
      rpc(id, "tools/call", { name: "probe_error_result_truncated", arguments: { x: 1 } });
    const answers = await (
      await post("claude-code/error-result-truncated", [call(1), call(2)])
    ).json();
    expect(answers[0].result.isError).toBe(true);
    expect(answers[1]).toEqual({
      jsonrpc: "2.0",
      id: 2,
      error: { code: -32600, message: "A batch may call the result probe once." },
    });
  });

  test("a body over 64 KiB is a 413 even without Content-Length", async () => {
    const padded = (pad: string) => JSON.stringify({ ...rpc(1, "ping"), params: { pad } });
    const ascii = await postStream(padded("a".repeat(60_000)));
    expect(ascii.status).toBe(200);
    // 2 bytes per character: about 80 KB on the wire, about 40 000 UTF-16 units.
    const multibyte = padded("é".repeat(40_000));
    expect(multibyte.length).toBeLessThan(64 * 1024);
    const response = await postStream(multibyte);
    expect(response.status).toBe(413);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect((await response.json()).error).toEqual({
      code: -32600,
      message: "Request body too large.",
    });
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
