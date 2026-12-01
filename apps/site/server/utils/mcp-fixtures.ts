import type { McpToolResult } from "@loadsheet/mcp";
import {
  MCP_FIXTURE_SERVER_INFO,
  mcpControlFixture,
  mcpFixtures,
  type McpFixtureServer,
} from "@loadsheet/mcp/fixtures";

/** Newest first. A client that asks for one of these gets it back; any other gets the newest. */
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY_BYTES = 64 * 1024;
/** MCP 2025-06-18 dropped JSON-RPC batches. A request without the header is 2025-03-26 by the spec's default. */
const BATCH_VERSION = "2025-03-26";
const MAX_BATCH = 10;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers":
    "content-type, accept, authorization, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-max-age": "86400",
};

/** A fixture server that may answer some tools with a fixed result instead of the echo. */
export interface ServedMcpFixture extends McpFixtureServer {
  /** What `tools/call` returns per tool name. */
  answers?: Record<string, McpToolResult>;
}

const DEMO_ORDERS = [
  { id: "0b7e5a52-3f1c-4d2a-9e8b-6c5d4f3a2b10", number: 1001, total: 12.5 },
  { id: "5c9d1e7f-8a2b-4c3d-b4e5-f6a7b8c9d0e1", number: 1002, total: 30 },
  { id: "a1b2c3d4-e5f6-4789-8abc-def012345678", number: 1003, total: 7.25 },
].map((order) => ({ ...order, organization: "demo", status: "open", note: null, coupon: null }));

/**
  `/api/fixtures/mcp/answers`: a demo shop whose read-only `search_orders` answers pretty-printed JSON with nulls, a
  constant column and UUIDs no tool takes back, beside `cancel_order`, which isn't read-only, so a page that calls only
  read-only tools refuses it. Every value is synthetic.
*/
export const mcpAnswersFixture: ServedMcpFixture = {
  initialize: {
    serverInfo: { ...MCP_FIXTURE_SERVER_INFO },
    instructions:
      "A loadsheet fixture for answer checks: the demo organization's orders. Call search_orders to list them.",
  },
  tools: [
    {
      name: "search_orders",
      description:
        "Use this to list the demo organization's orders whose customer matches a query.",
      annotations: { readOnlyHint: true },
      inputSchema: {
        type: "object",
        properties: { query: { type: "string", description: "Part of a customer name." } },
      },
    },
    {
      name: "cancel_order",
      description: "Use this to cancel one of the demo organization's orders by its number.",
      annotations: { readOnlyHint: false, destructiveHint: true },
      inputSchema: {
        type: "object",
        properties: { order_number: { type: "integer" } },
        required: ["order_number"],
      },
    },
  ],
  probe: "search_orders",
  answers: {
    search_orders: {
      content: [{ type: "text", text: JSON.stringify({ orders: DEMO_ORDERS }, null, 2) }],
    },
    cancel_order: {
      isError: true,
      content: [
        {
          type: "text",
          text: "This demo server cancels nothing. Call search_orders to see the orders instead.",
        },
      ],
    },
  },
};

/** The fixture server at `/api/fixtures/mcp/<client>/<rule>`, or `control` or `answers` alone. */
export function findMcpFixture(client: string, rule?: string): ServedMcpFixture | undefined {
  if (rule === undefined)
    return client === "control"
      ? mcpControlFixture
      : client === "answers"
        ? mcpAnswersFixture
        : undefined;
  const id = `${client}/${rule}`;
  return Object.hasOwn(mcpFixtures, id) ? mcpFixtures[id]!.server : undefined;
}

type JsonRpcId = string | number | null;
interface JsonRpcMessage {
  jsonrpc?: unknown;
  id?: unknown;
  method?: unknown;
  params?: unknown;
}

/**
  Answers one HTTP request as a stateless Streamable HTTP MCP server: POST JSON-RPC in, JSON out, no session and no
  event stream. Nothing about the request is kept.
*/
export async function answerMcpFixture(
  server: ServedMcpFixture | undefined,
  request: Request,
): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (!server) return json(404, { error: "not-found", message: "No MCP fixture at this path." });
  if (request.method !== "POST")
    return json(405, rpcError(null, -32000, "Method not allowed: POST JSON-RPC here."), {
      allow: "POST",
    });
  const text = await readBody(request);
  if (text === undefined) return json(413, rpcError(null, -32600, "Request body too large."));
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, rpcError(null, -32700, "Parse error."));
  }
  if (Array.isArray(body)) {
    const version = request.headers.get("mcp-protocol-version") ?? BATCH_VERSION;
    if (version !== BATCH_VERSION)
      return json(400, rpcError(null, -32600, "Batches are not supported."));
    if (!body.length) return json(400, rpcError(null, -32600, "Empty batch."));
    if (body.length > MAX_BATCH)
      return json(400, rpcError(null, -32600, `A batch holds at most ${MAX_BATCH} messages.`));
    // A result probe answers with a large payload, so a batch gets it once.
    let probed = false;
    const answers = body
      .map((message) => {
        if (server.result && callsProbe(server, message)) {
          if (probed)
            return rpcError(validId(message.id), -32600, "A batch may call the result probe once.");
          probed = true;
        }
        return answer(server, message);
      })
      .filter((item) => item !== undefined);
    return answers.length ? json(200, answers) : new Response(null, { status: 202, headers: CORS });
  }
  const reply = answer(server, body);
  return reply ? json(200, reply) : new Response(null, { status: 202, headers: CORS });
}

/** The body as text, or `undefined` once it passes `MAX_BODY_BYTES`. Counts bytes as they arrive. */
async function readBody(request: Request): Promise<string | undefined> {
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES) return;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_BODY_BYTES) {
      void reader.cancel().catch(() => {});
      return;
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/** The response to one message, or `undefined` for a notification or a client's response. */
function answer(server: ServedMcpFixture, input: unknown): object | undefined {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return rpcError(null, -32600, "Invalid request.");
  const message = input as JsonRpcMessage;
  const hasId = "id" in message && message.id !== undefined;
  if (typeof message.method !== "string") {
    // A response to a request the server never sends; acknowledge it like a notification.
    if (hasId && ("result" in message || "error" in message)) return;
    return rpcError(validId(message.id), -32600, "Invalid request.");
  }
  if (!hasId) return;
  const id = validId(message.id);
  if (message.jsonrpc !== "2.0")
    return rpcError(id, -32600, 'Invalid request: jsonrpc must be "2.0".');
  const params = (
    message.params && typeof message.params === "object" ? message.params : {}
  ) as Record<string, unknown>;
  switch (message.method) {
    case "initialize": {
      const asked = params.protocolVersion;
      const protocolVersion =
        typeof asked === "string" && PROTOCOL_VERSIONS.includes(asked)
          ? asked
          : PROTOCOL_VERSIONS[0];
      return result(id, {
        protocolVersion,
        capabilities: { tools: { listChanged: false } },
        ...server.initialize,
      });
    }
    case "ping":
      return result(id, {});
    case "tools/list":
      return result(id, { tools: server.tools });
    case "tools/call": {
      const name = params.name;
      if (typeof name !== "string" || !server.tools.some((tool) => tool.name === name))
        return rpcError(id, -32602, `Unknown tool: ${JSON.stringify(name)}.`);
      if (server.answers && Object.hasOwn(server.answers, name))
        return result(id, server.answers[name]!);
      if (name === server.probe && server.result) return result(id, server.result);
      const echo = { tool: name, arguments: params.arguments ?? {} };
      return result(id, { content: [{ type: "text", text: JSON.stringify(echo) }] });
    }
    // Some clients ask for these even when the server declares no resources or prompts.
    case "resources/list":
      return result(id, { resources: [] });
    case "resources/templates/list":
      return result(id, { resourceTemplates: [] });
    case "prompts/list":
      return result(id, { prompts: [] });
    default:
      return rpcError(id, -32601, `Method not found: ${message.method}.`);
  }
}

function callsProbe(server: McpFixtureServer, input: unknown): input is JsonRpcMessage {
  if (!input || typeof input !== "object") return false;
  const { id, method, params } = input as JsonRpcMessage;
  return (
    id !== undefined &&
    method === "tools/call" &&
    !!params &&
    typeof params === "object" &&
    (params as { name?: unknown }).name === server.probe
  );
}

function validId(id: unknown): JsonRpcId {
  return typeof id === "string" || typeof id === "number" ? id : null;
}

const result = (id: JsonRpcId, value: object) => ({ jsonrpc: "2.0", id, result: value });

const rpcError = (id: JsonRpcId, code: number, message: string) => ({
  jsonrpc: "2.0",
  id,
  error: { code, message },
});

function json(status: number, value: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      ...CORS,
      ...headers,
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}
