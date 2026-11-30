import {
  fetchMcpSession,
  fetchMcpToolList,
  McpFetchError,
  mcpReport,
  normalizeSession,
  type McpFetchErrorReason,
  type McpTool,
} from "@loadsheet/mcp";
import type { McpCheck, McpRefusedCall, McpSamplePreview } from "@loadsheet/ui";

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
  | SampleFailure;

type SampleFailure = { state: "failed"; reason: McpFetchErrorReason; status?: number };

export interface SampleMcpOptions {
  /** Sent with every request, such as the signed-in tab's `authorization`. */
  headers?: Record<string, string>;
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
}

export async function previewMcp(
  url: string,
  options: SampleMcpOptions = {},
): Promise<
  { state: "ready"; calls: McpSamplePreview[]; refused: McpRefusedCall[] } | SampleFailure
> {
  try {
    const list = await fetchMcpToolList(url, { clientInfo: CLIENT_INFO, ...options });
    const calls: McpSamplePreview[] = [];
    const refused: McpRefusedCall[] = [];
    for (const [name, tools] of groupTools(list.tools)) {
      if (!tools.every((tool) => tool.annotations?.readOnlyHint === true)) {
        refused.push({ name, reason: "not-read-only" });
        continue;
      }
      const args = groupArguments(tools);
      if (args) calls.push({ name, arguments: args });
      else refused.push({ name, reason: "no-arguments" });
    }
    return { state: "ready", calls, refused };
  } catch (error) {
    return sampleFailure(error);
  }
}

/** Dispatch only approved arguments that the calling session can still derive from its own list. */
export async function sampleMcp(
  url: string,
  approved: readonly McpSamplePreview[],
  options: SampleMcpOptions = {},
): Promise<McpSampleOutcome> {
  try {
    const skipped: McpRefusedCall[] = [];
    const { session, refused } = await fetchMcpSession(url, {
      clientInfo: CLIENT_INFO,
      ...options,
      calls: (list) => {
        const groups = groupTools(list.tools);
        return approved.filter((call) => {
          const tools = groups.get(call.name);
          if (!tools || !tools.every((tool) => tool.annotations?.readOnlyHint === true))
            return true;
          const args = groupArguments(tools);
          if (JSON.stringify(args) === JSON.stringify(call.arguments)) return true;
          skipped.push({ name: call.name, reason: "arguments-changed" });
          return false;
        });
      },
      timeout: 30_000,
      deadline: 120_000,
    });
    return {
      state: "done",
      report: mcpReport(session, { url }),
      refused: [...refused, ...skipped],
    };
  } catch (error) {
    return sampleFailure(error);
  }
}

function sampleFailure(error: unknown): SampleFailure {
  if (!(error instanceof McpFetchError)) throw error;
  return {
    state: "failed",
    reason: error.reason,
    ...(error.status === undefined ? {} : { status: error.status }),
  };
}

function groupTools(tools: McpTool[]): Map<string, McpTool[]> {
  const groups = new Map<string, McpTool[]>();
  for (const tool of tools) {
    const group = groups.get(tool.name);
    if (group) group.push(tool);
    else groups.set(tool.name, [tool]);
  }
  return groups;
}

function groupArguments(tools: McpTool[]): Record<string, unknown> | undefined {
  const [first, ...others] = tools;
  const args = first && sampleArguments(first);
  if (
    args &&
    others.every((tool) => JSON.stringify(sampleArguments(tool)) === JSON.stringify(args))
  )
    return args;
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
  const schema = tool.inputSchema;
  if (!schema) return undefined;
  const value = sampleValue(schema, schema, 0, { left: MAX_LENGTH });
  return value !== MISSING && isObject(value) ? value : undefined;
}

/** What the sample functions return when no value fits. */
const MISSING = Symbol("missing");

type SampleBudget = { left: number };
const ANNOTATIONS = new Set([
  "title",
  "description",
  "default",
  "examples",
  "$defs",
  "definitions",
]);

/** Fail closed on assertions the sampler does not guarantee, including keywords on a reference. */
function only(node: Record<string, unknown>, ...keys: string[]): boolean {
  return Object.keys(node).every((key) => ANNOTATIONS.has(key) || keys.includes(key));
}

function sampleValue(
  node: unknown,
  root: Record<string, unknown>,
  depth: number,
  budget: SampleBudget,
): unknown {
  if (!isObject(node) || depth > MAX_DEPTH || --budget.left < 0) return MISSING;
  if (typeof node.$ref === "string" && only(node, "$ref"))
    return sampleValue(resolve(node.$ref, root), root, depth + 1, budget);
  if ("const" in node && only(node, "const")) return node.const;
  if (Array.isArray(node.enum) && only(node, "enum"))
    return node.enum.length ? node.enum[0] : MISSING;
  if (Array.isArray(node.anyOf) && only(node, "anyOf")) {
    for (const option of node.anyOf) {
      const value = sampleValue(option, root, depth + 1, budget);
      if (value !== MISSING) return value;
    }
    return MISSING;
  }
  if (Array.isArray(node.allOf) && node.allOf.length === 1 && only(node, "allOf"))
    return sampleValue(node.allOf[0], root, depth + 1, budget);
  const types = Array.isArray(node.type)
    ? node.type
    : typeof node.type === "string"
      ? [node.type]
      : isObject(node.properties) || Array.isArray(node.required)
        ? ["object"]
        : [];
  for (const type of types) {
    const value = byType(type, node, root, depth, budget);
    if (value !== MISSING) return value;
  }
  return MISSING;
}

function byType(
  type: unknown,
  node: Record<string, unknown>,
  root: Record<string, unknown>,
  depth: number,
  budget: SampleBudget,
): unknown {
  switch (type) {
    case "null":
      return only(node, "type") ? null : MISSING;
    case "boolean":
      return only(node, "type") ? false : MISSING;
    case "integer":
    case "number":
      return only(node, "type", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum")
        ? sampleNumber(node, type === "integer")
        : MISSING;
    case "string": {
      if (!only(node, "type", "minLength", "maxLength", "format")) return MISSING;
      const minLength = node.minLength ?? 0;
      if (!boundedCount(minLength, MAX_LENGTH)) return MISSING;
      if (typeof node.format === "string") {
        const value = Object.hasOwn(FORMATS, node.format) ? FORMATS[node.format] : undefined;
        return value !== undefined &&
          value.length >= minLength &&
          withinMax(value.length, node.maxLength)
          ? value
          : MISSING;
      }
      return withinMax(minLength, node.maxLength) ? "a".repeat(minLength) : MISSING;
    }
    case "array": {
      if (!only(node, "type", "items", "minItems", "maxItems", "uniqueItems")) return MISSING;
      const minItems = node.minItems ?? 0;
      if (!boundedCount(minItems, MAX_LENGTH) || !withinMax(minItems, node.maxItems))
        return MISSING;
      if (node.uniqueItems === true && minItems > 1) return MISSING;
      if (!minItems) return [];
      const items: unknown[] = [];
      for (let index = 0; index < minItems; index++) {
        const item = sampleValue(node.items, root, depth + 1, budget);
        if (item === MISSING) return MISSING;
        items.push(item);
      }
      return items;
    }
    case "object": {
      if (
        !only(
          node,
          "type",
          "properties",
          "required",
          "additionalProperties",
          "minProperties",
          "maxProperties",
        )
      )
        return MISSING;
      const properties = isObject(node.properties) ? node.properties : {};
      const required = Array.isArray(node.required) ? node.required : [];
      const value: Record<string, unknown> = Object.create(null);
      for (const name of required) {
        if (typeof name !== "string" || !Object.hasOwn(properties, name)) return MISSING;
        const property = sampleValue(properties[name], root, depth + 1, budget);
        if (property === MISSING) return MISSING;
        value[name] = property;
      }
      const count = Object.keys(value).length;
      return boundedCount(node.minProperties ?? 0, count) && withinMax(count, node.maxProperties)
        ? value
        : MISSING;
    }
    default:
      return MISSING;
  }
}

function boundedCount(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}

function withinMax(count: number, max: unknown): boolean {
  return max === undefined || (typeof max === "number" && Number.isInteger(max) && count <= max);
}

/** The number nearest zero inside the schema's bounds, or MISSING when they leave no easy one. */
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
  return Number.isFinite(value) &&
    value >= low &&
    value <= high &&
    (exclusiveMin === undefined || value > exclusiveMin) &&
    (exclusiveMax === undefined || value < exclusiveMax)
    ? value
    : MISSING;
}

/** A local `#/…` reference; any other leads nowhere. */
function resolve(ref: string, root: Record<string, unknown>): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let node: unknown = root;
  try {
    const fragment = decodeURIComponent(ref.slice(1));
    for (const part of fragment.slice(1).split("/")) {
      if (/~(?![01])/.test(part)) return undefined;
      const key = part.replaceAll("~1", "/").replaceAll("~0", "~");
      if (!isObject(node) || !Object.hasOwn(node, key)) return undefined;
      node = node[key];
    }
  } catch {
    return undefined;
  }
  return node;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
