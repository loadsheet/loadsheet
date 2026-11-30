import {
  fetchMcpSession,
  fetchMcpToolList,
  McpFetchError,
  mcpReport,
  normalizeSession,
  type McpFetchErrorReason,
  type McpSampleCall,
  type McpTool,
} from "@loadsheet/mcp";
import type { McpCheck, McpRefusedCall } from "@loadsheet/ui";

/**
  The MCP check page's work that stays in the visitor's tab: checking a pasted session, and calling a server's
  read-only tools to measure their answers. Nothing here sends a request to loadsheet.dev; the page loads this module
  only when the visitor pastes a session or asks for sample calls, so `@loadsheet/mcp` stays out of the main bundle.
*/

const CLIENT_INFO = { name: "loadsheet.dev", version: "1" };

/**
  Checks a pasted `tools/list`, or a session `{ initialize, tools, calls }`, in the tab. Throws a TypeError that says
  what's wrong with the input when it isn't one.
*/
export function checkSession(text: string): McpCheck {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    throw new TypeError("That isn't JSON.");
  }
  return mcpReport(normalizeSession(input));
}

export type McpSampleOutcome =
  | { state: "done"; report: McpCheck; refused: McpRefusedCall[] }
  | { state: "failed"; reason: McpFetchErrorReason; status?: number };

export interface SampleMcpOptions {
  /** Sent with every request, such as the signed-in tab's `authorization`. */
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
}

/**
  Reads `url`'s tools from the tab, then calls each tool once in one session with arguments made from its input
  schema, and checks the answers. `fetchMcpSession` refuses every tool not listed with `readOnlyHint: true` before any
  call; a read-only tool whose required arguments can't be made up is refused here as `no-arguments`. The refused list
  follows the tools' order and holds names and reasons only.
*/
export async function sampleMcp(
  url: string,
  options: SampleMcpOptions = {},
): Promise<McpSampleOutcome> {
  const base = {
    clientInfo: CLIENT_INFO,
    ...(options.headers ? { headers: options.headers } : {}),
    ...(options.fetch ? { fetch: options.fetch } : {}),
  };
  try {
    const list = await fetchMcpToolList(url, { ...base, timeout: 10_000, deadline: 15_000 });
    const calls: McpSampleCall[] = [];
    const skipped: McpRefusedCall[] = [];
    const seen = new Set<string>();
    for (const tool of list.tools) {
      // A name listed twice is called once; fetchMcpSession refuses it unless every entry is read-only.
      if (seen.has(tool.name)) continue;
      seen.add(tool.name);
      // Every other tool goes to fetchMcpSession too, which names it as not read-only and never calls it.
      if (tool.annotations?.readOnlyHint !== true) {
        calls.push({ name: tool.name });
        continue;
      }
      const args = sampleArguments(tool);
      if (args) calls.push({ name: tool.name, arguments: args });
      else skipped.push({ name: tool.name, reason: "no-arguments" });
    }
    // Tools do real work, so each call and the whole read get the CLI's `--call` limits.
    const { session, refused } = await fetchMcpSession(url, {
      ...base,
      calls,
      timeout: 30_000,
      deadline: 120_000,
    });
    const order = new Map(list.tools.map((tool, index) => [tool.name, index]));
    const all = [...refused, ...skipped].sort(
      (a, b) => (order.get(a.name) ?? Infinity) - (order.get(b.name) ?? Infinity),
    );
    return { state: "done", report: mcpReport(session, { url }), refused: all };
  } catch (error) {
    if (!(error instanceof McpFetchError)) throw error;
    return {
      state: "failed",
      reason: error.reason,
      ...(error.status === undefined ? {} : { status: error.status }),
    };
  }
}

const FORMATS: Record<string, string> = {
  "date-time": "2025-01-01T00:00:00Z",
  date: "2025-01-01",
  time: "00:00:00Z",
  email: "user@example.com",
  uri: "https://example.com",
  url: "https://example.com",
  uuid: "00000000-0000-4000-8000-000000000000",
};
const MAX_DEPTH = 8;
/** The longest string and array made up; a schema asking for more is refused rather than filling the tab. */
const MAX_LENGTH = 1024;

/**
  The smallest arguments `tool`'s input schema accepts: its required properties only, each with the least value its
  schema allows. Undefined when a required value can't be made up, such as a string with a `pattern`.
*/
export function sampleArguments(tool: McpTool): Record<string, unknown> | undefined {
  const schema = tool.inputSchema ?? { type: "object" };
  const value = sampleValue(schema, schema, 0);
  return value !== MISSING && isObject(value) ? value : undefined;
}

/** What the sample functions return when no value fits. */
const MISSING = Symbol("missing");

function sampleValue(node: unknown, root: Record<string, unknown>, depth: number): unknown {
  if (!isObject(node) || depth > MAX_DEPTH) return MISSING;
  if (typeof node.$ref === "string") return sampleValue(resolve(node.$ref, root), root, depth + 1);
  if ("const" in node) return node.const;
  if (Array.isArray(node.enum)) return node.enum.length ? node.enum[0] : MISSING;
  for (const key of ["anyOf", "oneOf"] as const) {
    const options = node[key];
    if (!Array.isArray(options)) continue;
    for (const option of options) {
      const value = sampleValue({ ...without(node, key), ...asObject(option) }, root, depth + 1);
      if (value !== MISSING) return value;
    }
    return MISSING;
  }
  if (Array.isArray(node.allOf)) {
    if (node.allOf.length !== 1) return MISSING;
    return sampleValue({ ...without(node, "allOf"), ...asObject(node.allOf[0]) }, root, depth + 1);
  }
  const types = Array.isArray(node.type)
    ? node.type
    : typeof node.type === "string"
      ? [node.type]
      : isObject(node.properties) || Array.isArray(node.required)
        ? ["object"]
        : [];
  for (const type of types) {
    const value = byType(type, node, root, depth);
    if (value !== MISSING) return value;
  }
  return MISSING;
}

function byType(
  type: unknown,
  node: Record<string, unknown>,
  root: Record<string, unknown>,
  depth: number,
): unknown {
  switch (type) {
    case "null":
      return null;
    case "boolean":
      return false;
    case "integer":
    case "number":
      return sampleNumber(node, type === "integer");
    case "string": {
      if (node.pattern !== undefined) return MISSING;
      const minLength = typeof node.minLength === "number" ? node.minLength : 0;
      if (!(minLength <= MAX_LENGTH)) return MISSING;
      if (typeof node.format === "string") {
        const value = FORMATS[node.format];
        return value !== undefined && value.length >= minLength ? value : MISSING;
      }
      return "a".repeat(minLength);
    }
    case "array": {
      const minItems = typeof node.minItems === "number" ? node.minItems : 0;
      if (!minItems) return [];
      if (!(minItems <= MAX_LENGTH)) return MISSING;
      const item = sampleValue(node.items, root, depth + 1);
      return item === MISSING ? MISSING : Array.from({ length: minItems }, () => item);
    }
    case "object": {
      const properties = isObject(node.properties) ? node.properties : {};
      const required = Array.isArray(node.required) ? node.required : [];
      const value: Record<string, unknown> = {};
      for (const name of required) {
        if (typeof name !== "string" || !Object.hasOwn(properties, name)) return MISSING;
        const property = sampleValue(properties[name], root, depth + 1);
        if (property === MISSING) return MISSING;
        value[name] = property;
      }
      return value;
    }
    default:
      return MISSING;
  }
}

/** The number nearest zero inside the schema's bounds, or MISSING when its bounds or `multipleOf` leave no easy one. */
function sampleNumber(node: Record<string, unknown>, integer: boolean): unknown {
  const num = (key: string) => (typeof node[key] === "number" ? (node[key] as number) : undefined);
  const exclusiveMin = num("exclusiveMinimum");
  const exclusiveMax = num("exclusiveMaximum");
  const step = integer ? 1 : 0.5;
  const low = Math.max(
    num("minimum") ?? -Infinity,
    exclusiveMin === undefined ? -Infinity : exclusiveMin + step,
  );
  const high = Math.min(
    num("maximum") ?? Infinity,
    exclusiveMax === undefined ? Infinity : exclusiveMax - step,
  );
  let value = Math.min(Math.max(0, low), high);
  if (integer) value = value > 0 ? Math.ceil(value) : Math.floor(value);
  const multipleOf = num("multipleOf");
  if (multipleOf) value = Math.ceil(value / multipleOf) * multipleOf;
  return value >= low && value <= high ? value : MISSING;
}

/** A local `#/…` reference; any other leads nowhere. */
function resolve(ref: string, root: Record<string, unknown>): unknown {
  if (!ref.startsWith("#")) return undefined;
  let node: unknown = root;
  for (const part of ref.slice(1).split("/").slice(1)) {
    const key = decodeURIComponent(part).replaceAll("~1", "/").replaceAll("~0", "~");
    if (!isObject(node) || !Object.hasOwn(node, key)) return undefined;
    node = node[key];
  }
  return node;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const asObject = (value: unknown) => (isObject(value) ? value : {});

function without(node: Record<string, unknown>, key: string): Record<string, unknown> {
  const { [key]: _, ...rest } = node;
  return rest;
}
