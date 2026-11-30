import { mcpControlFixture, mcpFixtures, type McpFixtureServer } from "@loadsheet/mcp/fixtures";

/** Newest first. A client that asks for one of these gets it back; any other gets the newest. */
const PROTOCOL_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const MAX_BODY_BYTES = 64 * 1024;

const CORS = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "POST, OPTIONS",
  "access-control-allow-headers":
    "content-type, accept, authorization, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-max-age": "86400",
};

/** The fixture server at `/api/fixtures/mcp/<client>/<rule>`, or `control` alone. */
export function findMcpFixture(client: string, rule?: string): McpFixtureServer | undefined {
  if (rule === undefined) return client === "control" ? mcpControlFixture : undefined;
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
  server: McpFixtureServer | undefined,
  request: Request,
): Promise<Response> {
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: CORS });
  if (!server) return json(404, { error: "not-found", message: "No MCP fixture at this path." });
  if (request.method !== "POST")
    return json(405, rpcError(null, -32000, "Method not allowed: POST JSON-RPC here."), {
      allow: "POST",
    });
  if (Number(request.headers.get("content-length")) > MAX_BODY_BYTES)
    return json(413, rpcError(null, -32600, "Request body too large."));
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES)
    return json(413, rpcError(null, -32600, "Request body too large."));
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return json(400, rpcError(null, -32700, "Parse error."));
  }
  if (Array.isArray(body)) {
    if (!body.length) return json(400, rpcError(null, -32600, "Empty batch."));
    const answers = body
      .map((message) => answer(server, message))
      .filter((item) => item !== undefined);
    return answers.length ? json(200, answers) : new Response(null, { status: 202, headers: CORS });
  }
  const reply = answer(server, body);
  return reply ? json(200, reply) : new Response(null, { status: 202, headers: CORS });
}

/** The response to one message, or `undefined` for a notification or a client's response. */
function answer(server: McpFixtureServer, input: unknown): object | undefined {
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
