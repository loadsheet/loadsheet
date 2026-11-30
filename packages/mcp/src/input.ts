import { isSchema } from "./schema.ts";
import type {
  McpCall,
  McpInitializeResult,
  McpSession,
  McpTool,
  McpToolList,
  McpToolResult,
} from "./types.ts";

/**
 * Accepts a bare tools array, `{ tools }`, `{ initialize, tools }`, or a raw JSON-RPC
 * `tools/list` response, so callers can pass whatever their MCP client or test captured.
 */
export function normalizeToolList(input: unknown): McpToolList {
  if (Array.isArray(input)) return { tools: validateTools(input) };
  if (isSchema(input)) {
    rejectJsonRpcError(input, "tools/list");
    if (Array.isArray(input.tools)) {
      const initialize =
        input.initialize === undefined ? undefined : validateInitialize(input.initialize);
      return { ...(initialize ? { initialize } : {}), tools: validateTools(input.tools) };
    }
    if ("jsonrpc" in input && isSchema(input.result) && Array.isArray(input.result.tools))
      return { tools: validateTools(input.result.tools) };
  }
  throw new TypeError(
    "Expected a tools array, `{ tools }`, `{ initialize, tools }`, or a JSON-RPC tools/list response.",
  );
}

/**
 * Accepts what `normalizeToolList` accepts, plus `calls: [{ name, arguments?, result }]` on an
 * object, where each `result` may be a `tools/call` result or the JSON-RPC response carrying it.
 */
export function normalizeSession(input: unknown): McpSession {
  const list = normalizeToolList(input);
  if (!isSchema(input) || input.calls === undefined) return list;
  if (!Array.isArray(input.calls)) throw new TypeError("`calls` must be an array.");
  return { ...list, calls: input.calls.map(validateCall) };
}

function validateCall(call: unknown, index: number): McpCall {
  if (!isSchema(call) || typeof call.name !== "string")
    throw new TypeError(`calls[${index}] is not a tools/call with a string \`name\`.`);
  if (call.arguments !== undefined && !isSchema(call.arguments))
    throw new TypeError(`calls[${index}].arguments must be an object.`);
  let result: McpToolResult;
  try {
    result = normalizeToolResult(call.result);
  } catch (error) {
    throw new TypeError(`calls[${index}].result: ${(error as Error).message}`);
  }
  return {
    name: call.name,
    ...(call.arguments === undefined ? {} : { arguments: call.arguments }),
    result,
  };
}

export function validateInitialize(value: unknown): McpInitializeResult {
  if (!isSchema(value)) throw new TypeError("`initialize` must be an object.");
  for (const field of ["instructions", "protocolVersion"] as const) {
    if (value[field] !== undefined && typeof value[field] !== "string")
      throw new TypeError(`\`initialize.${field}\` must be a string.`);
  }
  const { serverInfo } = value;
  if (serverInfo !== undefined) {
    if (!isSchema(serverInfo)) throw new TypeError("`initialize.serverInfo` must be an object.");
    for (const field of ["name", "title", "version"] as const) {
      if (serverInfo[field] !== undefined && typeof serverInfo[field] !== "string")
        throw new TypeError(`\`initialize.serverInfo.${field}\` must be a string.`);
    }
  }
  return value as McpInitializeResult;
}

/** Accepts a `tools/call` result or the raw JSON-RPC response that carries it. */
export function normalizeToolResult(input: unknown): McpToolResult {
  if (isSchema(input)) {
    rejectJsonRpcError(input, "tools/call");
    const isEnvelope =
      "jsonrpc" in input && ("id" in input || "result" in input || "error" in input);
    const result = isEnvelope ? input.result : input;
    if (isSchema(result) && (result.content === undefined || Array.isArray(result.content)))
      return result as McpToolResult;
  }
  throw new TypeError("Expected a tools/call result or a JSON-RPC tools/call response.");
}

// An error response has no result to check; reading it as an empty result would pass every check.
// The message keeps only the numeric code: the server's error text can be private, and callers
// print this message.
function rejectJsonRpcError(input: Record<string, unknown>, method: string): void {
  if (!("jsonrpc" in input) || !isSchema(input.error)) return;
  const { code } = input.error;
  throw new TypeError(
    `Expected a JSON-RPC ${method} result, got an error response${typeof code === "number" ? ` ${code}` : ""}.`,
  );
}

export function isMcpTool(tool: unknown): tool is McpTool {
  return isSchema(tool) && typeof tool.name === "string";
}

export function validateTools(tools: unknown[]): McpTool[] {
  tools.forEach((tool, index) => {
    if (!isMcpTool(tool))
      throw new TypeError(`tools[${index}] is not an MCP tool with a string \`name\`.`);
  });
  return tools as McpTool[];
}
