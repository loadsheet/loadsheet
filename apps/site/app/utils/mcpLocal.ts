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
    let remaining = MAX_PREVIEW_BYTES - 2;
    for (const [name, tools] of groupTools(list.tools)) {
      if (!tools.every((tool) => tool.annotations?.readOnlyHint === true)) {
        refused.push({ name, reason: "not-read-only" });
        continue;
      }
      const candidate = groupCandidate(name, tools, remaining);
      if (typeof candidate === "string") refused.push({ name, reason: candidate });
      else {
        calls.push(candidate.call);
        remaining -= candidate.bytes;
      }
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
        let remaining = MAX_PREVIEW_BYTES - 2;
        return approved.flatMap((call) => {
          const tools = groups.get(call.name);
          if (!tools || !tools.every((tool) => tool.annotations?.readOnlyHint === true))
            return [call];
          const candidate = groupCandidate(call.name, tools, remaining);
          if (typeof candidate !== "string") {
            if (JSON.stringify(candidate.call.arguments) === JSON.stringify(call.arguments)) {
              remaining -= candidate.bytes;
              return [candidate.call];
            }
          }
          skipped.push({
            name: call.name,
            reason: candidate === "arguments-too-large" ? candidate : "arguments-changed",
          });
          return [];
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

function groupCandidate(
  name: string,
  tools: McpTool[],
  remaining: number,
): { call: McpSamplePreview; bytes: number } | "no-arguments" | "arguments-too-large" {
  try {
    const budget = { left: MAX_LENGTH, bytes: MAX_CANDIDATE_BYTES };
    charge(budget, '{"name":,"arguments":},'.length);
    chargeScalar(budget, name);
    const start = budget.bytes;
    let args: Record<string, unknown> | undefined;
    let encoded: string | undefined;
    let bytes = 0;
    for (const tool of tools) {
      budget.bytes = start;
      const next = makeArguments(tool, budget);
      if (!next) return "no-arguments";
      const json = JSON.stringify(next);
      if (args && json !== encoded) return "no-arguments";
      args = next;
      encoded = json;
      bytes = MAX_CANDIDATE_BYTES - budget.bytes;
    }
    if (bytes > remaining) return "arguments-too-large";
    return args ? { call: { name, arguments: args }, bytes } : "no-arguments";
  } catch (error) {
    if (error instanceof SampleTooLarge) return "arguments-too-large";
    throw error;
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
const MAX_CANDIDATE_BYTES = 16 * 1024;
const MAX_PREVIEW_BYTES = 64 * 1024;
const encoder = new TextEncoder();
const DIALECTS = new Set([
  "http://json-schema.org/draft-07/schema#",
  "https://json-schema.org/draft-07/schema#",
  "https://json-schema.org/draft/2020-12/schema",
]);

/**
  The smallest arguments `tool`'s input schema accepts: its required properties only, each with the least value its
  schema allows. Undefined when a required value can't be made up, such as a string with a `pattern`.
*/
export function sampleArguments(tool: McpTool): Record<string, unknown> | undefined {
  const candidate = groupCandidate(tool.name, [tool], MAX_PREVIEW_BYTES);
  return typeof candidate === "string" ? undefined : candidate.call.arguments;
}

function makeArguments(tool: McpTool, budget: SampleBudget): Record<string, unknown> | undefined {
  const schema = tool.inputSchema;
  if (!schema) return undefined;
  if (Object.hasOwn(schema, "$schema") && !DIALECTS.has(schema.$schema as string)) return undefined;
  const value = sampleValue(schema, schema, 0, budget);
  return value !== MISSING && isObject(value) ? value : undefined;
}

/** What the sample functions return when no value fits. */
const MISSING = Symbol("missing");

type SampleBudget = { left: number; bytes: number };
class SampleTooLarge extends Error {}

function charge(budget: SampleBudget, bytes: number) {
  budget.bytes -= bytes;
  if (budget.bytes < 0) throw new SampleTooLarge();
}

function chargeScalar(budget: SampleBudget, value: unknown) {
  if (typeof value === "string" && value.length > budget.bytes) throw new SampleTooLarge();
  charge(budget, encoder.encode(JSON.stringify(value)).length);
}

/** Count a literal without constructing its serialized form or walking beyond the budget. */
function chargeLiteral(budget: SampleBudget, value: unknown, depth: number) {
  if (depth > MAX_DEPTH) throw new SampleTooLarge();
  if (Array.isArray(value)) {
    charge(budget, 2 + Math.max(0, value.length - 1));
    for (const item of value) chargeLiteral(budget, item, depth + 1);
  } else if (isObject(value)) {
    charge(budget, 2);
    let separator = 0;
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      charge(budget, 1 + separator);
      chargeScalar(budget, key);
      chargeLiteral(budget, value[key], depth + 1);
      separator = 1;
    }
  } else {
    chargeScalar(budget, value);
  }
}
const ANNOTATIONS = new Set([
  "title",
  "description",
  "default",
  "examples",
  "$defs",
  "definitions",
]);

/** Fail closed on assertions the sampler does not guarantee, including keywords on a reference. */
function only(
  node: Record<string, unknown>,
  root: Record<string, unknown>,
  ...keys: string[]
): boolean {
  return Object.keys(node).every(
    (key) => ANNOTATIONS.has(key) || (node === root && key === "$schema") || keys.includes(key),
  );
}

function sampleValue(
  node: unknown,
  root: Record<string, unknown>,
  depth: number,
  budget: SampleBudget,
): unknown {
  const before = budget.bytes;
  const value = generateValue(node, root, depth, budget);
  if (value === MISSING) budget.bytes = before;
  return value;
}

function generateValue(
  node: unknown,
  root: Record<string, unknown>,
  depth: number,
  budget: SampleBudget,
): unknown {
  if (!isObject(node) || depth > MAX_DEPTH || --budget.left < 0) return MISSING;
  if (typeof node.$ref === "string" && only(node, root, "$ref"))
    return sampleValue(resolve(node.$ref, root), root, depth + 1, budget);
  if ("const" in node && only(node, root, "const")) {
    chargeLiteral(budget, node.const, depth);
    return node.const;
  }
  if (Array.isArray(node.enum) && only(node, root, "enum") && node.enum.length) {
    chargeLiteral(budget, node.enum[0], depth);
    return node.enum[0];
  }
  if (Array.isArray(node.anyOf) && only(node, root, "anyOf")) {
    const before = budget.bytes;
    let oversized = false;
    for (const option of node.anyOf) {
      if (budget.left <= 0) break;
      try {
        const value = sampleValue(option, root, depth + 1, budget);
        if (value !== MISSING) return value;
      } catch (error) {
        if (!(error instanceof SampleTooLarge)) throw error;
        oversized = true;
        budget.bytes = before;
      }
    }
    if (oversized) throw new SampleTooLarge();
    return MISSING;
  }
  if (Array.isArray(node.allOf) && node.allOf.length === 1 && only(node, root, "allOf"))
    return sampleValue(node.allOf[0], root, depth + 1, budget);
  const types = Array.isArray(node.type)
    ? node.type
    : typeof node.type === "string"
      ? [node.type]
      : isObject(node.properties) || Array.isArray(node.required)
        ? ["object"]
        : [];
  for (const type of types) {
    const before = budget.bytes;
    const value = byType(type, node, root, depth, budget);
    if (value !== MISSING) {
      if (typeof value !== "object" || value === null) chargeScalar(budget, value);
      return value;
    }
    budget.bytes = before;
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
      return only(node, root, "type") ? null : MISSING;
    case "boolean":
      return only(node, root, "type") ? false : MISSING;
    case "integer":
    case "number":
      return only(node, root, "type", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum")
        ? sampleNumber(node, type === "integer")
        : MISSING;
    case "string": {
      if (!only(node, root, "type", "minLength", "maxLength", "format")) return MISSING;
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
      if (!only(node, root, "type", "items", "minItems", "maxItems", "uniqueItems")) return MISSING;
      const minItems = node.minItems ?? 0;
      if (!boundedCount(minItems, MAX_LENGTH) || !withinMax(minItems, node.maxItems))
        return MISSING;
      if (node.uniqueItems === true && minItems > 1) return MISSING;
      charge(budget, 2 + Math.max(0, minItems - 1));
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
          root,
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
      charge(budget, 2 + Math.max(0, required.length - 1));
      const value: Record<string, unknown> = Object.create(null);
      for (const name of required) {
        if (typeof name !== "string" || !Object.hasOwn(properties, name)) return MISSING;
        charge(budget, 1);
        chargeScalar(budget, name);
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

/** Follow known schema locations only, without crossing into another schema resource. */
function resolve(ref: string, root: Record<string, unknown>): unknown {
  if (!ref.startsWith("#/")) return undefined;
  let node: unknown = root;
  try {
    const fragment = decodeURIComponent(ref.slice(1));
    const parts = fragment.slice(1).split("/");
    if (parts.some((part) => /~(?![01])/.test(part))) return undefined;
    const keys = parts.map((part) => part.replaceAll("~1", "/").replaceAll("~0", "~"));
    for (let index = 0; index < keys.length; index++) {
      const key = keys[index]!;
      if (!isObject(node) || !Object.hasOwn(node, key)) return undefined;
      node = node[key];
      if (
        key === "$defs" ||
        key === "definitions" ||
        key === "properties" ||
        key === "patternProperties"
      ) {
        const name = keys[++index];
        if (name === undefined || !isObject(node) || !Object.hasOwn(node, name)) return undefined;
        node = node[name];
      } else if (key !== "items" && key !== "additionalProperties") {
        return undefined;
      }
      if (!isObject(node) || Object.hasOwn(node, "$id") || Object.hasOwn(node, "$schema"))
        return undefined;
    }
  } catch {
    return undefined;
  }
  return node;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
