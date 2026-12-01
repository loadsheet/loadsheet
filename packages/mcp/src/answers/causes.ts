import { reportableKeys } from "../keys.ts";
import { claudeTokens, MCP_CHARS_PER_TOKEN } from "../tokens.ts";
import type { McpAmount, McpAnswerCause, McpAnswerContext, McpCall, McpTool } from "../types.ts";
import { answerChars } from "./answer.ts";

/** What an answer's causes add, each on its own, and what all of them remove applied in sequence. */
export interface McpAnswerCauses {
  causes: McpAnswerCause[];
  removable: McpAmount;
}

/** The causes in the order `removable` applies them; `indent` comes last because it needs the text. */
export const MCP_ANSWER_CAUSES = [
  "constant-column",
  "null",
  "uuid",
  "color",
  "dotted-prefix",
  "decimals",
  "midnight",
  "indent",
] as const;

export type McpAnswerCauseId = (typeof MCP_ANSWER_CAUSES)[number];

type DataCause = Exclude<McpAnswerCauseId, "indent">;

/** Characters per Claude token for what each cause removes. */
const RATIO: Record<McpAnswerCauseId, number> = {
  "constant-column": MCP_CHARS_PER_TOKEN.answer,
  null: MCP_CHARS_PER_TOKEN.answer,
  uuid: MCP_CHARS_PER_TOKEN.uuid,
  color: MCP_CHARS_PER_TOKEN.answer,
  "dotted-prefix": MCP_CHARS_PER_TOKEN.dottedPrefix,
  decimals: MCP_CHARS_PER_TOKEN.answer,
  midnight: MCP_CHARS_PER_TOKEN.answer,
  indent: MCP_CHARS_PER_TOKEN.indent,
};

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const COLOR =
  /^(#[\da-f]{3,8}|rgba?\(\s*[\d.]+%?\s*,\s*[\d.]+%?\s*,\s*[\d.]+%?\s*(,\s*[\d.]+%?\s*)?\)|hsla?\([^)]*\))$/i;
const MIDNIGHT = /^(\d{4}-\d{2}-\d{2})T00:00:00(\.0+)?(Z|[+-]00:?00)?$/;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T/;
const ID_PROPERTY = /(^|_|[a-z])(id|ids|Id|Ids|ID|uuid)$/;

type JsonObject = { [key: string]: unknown };

/** One step's result: the answer without the cause, and where the cause was. */
interface Removal {
  value: unknown;
  count: number;
  keys: string[];
}

interface Analysis {
  /** Whether a listed tool takes an id, so UUIDs in answers can be sent back. Absent: no list. */
  acceptsIds: boolean | undefined;
}

/**
 * Measures what each cause (indentation, nulls, constant columns, dotted prefixes, …) adds to one
 * answer. Each cause is measured on its own against the compact answer, so causes overlap;
 * `removable` applies every cause in sequence and measures what is left. Error answers and answers
 * that aren't JSON have no causes. The UUID cause needs `context.tools`.
 */
export function answerCauses(call: McpCall, context: McpAnswerContext): McpAnswerCauses {
  const none: McpAnswerCauses = { causes: [], removable: { chars: 0, tokens: 0 } };
  if (call.result.isError === true) return none;
  const parts = answerParts(call);
  if (parts.length === 0) return none;
  const total = claudeTokens(answerChars(call.result), MCP_CHARS_PER_TOKEN.answer);
  const analysis: Analysis = { acceptsIds: context.tools ? acceptsIds(context.tools) : undefined };

  const causes: McpAnswerCause[] = [];
  const indent = indentation(parts);
  const add = (cause: McpAnswerCauseId, chars: number, count: number, keys: string[]) => {
    if (chars <= 0) return;
    // The answer's tokens are an estimate at one ratio, so a cause can't count for more than all of it.
    const tokens = Math.min(claudeTokens(chars, RATIO[cause]), total);
    const reportable = keys.length ? reportableKeys(keys) : undefined;
    causes.push({
      cause,
      chars,
      tokens,
      share: total ? tokens / total : 0,
      count,
      ...(reportable ? { keys: reportable } : {}),
    });
  };

  for (const cause of MCP_ANSWER_CAUSES) {
    if (cause === "indent") {
      add(cause, indent.chars, indent.lines, []);
      continue;
    }
    let chars = 0;
    let count = 0;
    const keys: string[] = [];
    for (const part of parts) {
      const removal = remove(cause, part.data, analysis);
      if (!removal) continue;
      chars += size(part.data) - size(removal.value);
      count += removal.count;
      keys.push(...removal.keys);
    }
    add(cause, chars, count, keys);
  }

  let chars = 0;
  let tokens = 0;
  for (const part of parts) {
    let value = part.data;
    for (const cause of MCP_ANSWER_CAUSES) {
      if (cause === "indent") continue;
      const removal = remove(cause, value, analysis);
      if (!removal) continue;
      const delta = size(value) - size(removal.value);
      chars += delta;
      tokens += delta / RATIO[cause];
      value = removal.value;
    }
  }
  chars += indent.chars;
  tokens += indent.chars / RATIO.indent;
  return { causes, removable: { chars, tokens: Math.min(Math.round(tokens), total) } };
}

/** One piece of the answer as data, and its text when it came as text. */
interface Part {
  data: unknown;
  text?: string;
}

/**
 * The answer as data, measured the way `answerChars` measures it: each text item that holds a JSON
 * object or array, or the structured content when the answer has no text.
 */
function answerParts(call: McpCall): Part[] {
  const texts = (call.result.content ?? [])
    .filter((item) => item?.type === "text" && typeof item.text === "string")
    .map((item) => item.text as string);
  if (texts.some((text) => text.length > 0)) {
    const parts: Part[] = [];
    for (const text of texts) {
      const data = parseJson(text);
      if (data !== null && typeof data === "object") parts.push({ data, text });
    }
    return parts;
  }
  const structured = call.result.structuredContent;
  return structured !== null && typeof structured === "object" ? [{ data: structured }] : [];
}

function parseJson(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return undefined;
  try {
    return JSON.parse(trimmed);
  } catch {
    return undefined;
  }
}

function remove(cause: DataCause, value: unknown, analysis: Analysis): Removal | undefined {
  switch (cause) {
    case "constant-column":
      return removeConstantColumns(value);
    case "null":
      return removeFields(value, (_key, field) => isEmpty(field));
    case "uuid":
      if (analysis.acceptsIds !== false) return undefined;
      return removeFields(value, (_key, field) => isUuidValue(field), uuidCount);
    case "color":
      return removeFields(
        value,
        (_key, field) => typeof field === "string" && COLOR.test(field.trim()),
      );
    case "dotted-prefix":
      return removeDottedPrefixes(value);
    case "decimals":
      return replaceLeaves(value, (_key, leaf) => (typeof leaf === "number" ? round(leaf) : leaf));
    case "midnight": {
      const keys = midnightKeys(value);
      return replaceLeaves(value, (key, leaf) =>
        typeof leaf === "string" && key !== undefined && keys.has(key)
          ? leaf.replace(MIDNIGHT, "$1")
          : leaf,
      );
    }
  }
}

/** Drops each object field `drop` matches, at any depth. */
function removeFields(
  value: unknown,
  drop: (key: string, field: unknown) => boolean,
  weight: (field: unknown) => number = () => 1,
): Removal {
  let count = 0;
  const keys: string[] = [];
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    if (!isObject(node)) return node;
    const out: JsonObject = {};
    for (const [key, field] of Object.entries(node)) {
      if (drop(key, field)) {
        count += weight(field);
        keys.push(key);
        continue;
      }
      out[key] = visit(field);
    }
    return out;
  };
  return { value: visit(value), count, keys };
}

/** Replaces leaf values, passing each the key it sits under (an array's items get the array's key). */
function replaceLeaves(
  value: unknown,
  replace: (key: string | undefined, leaf: unknown) => unknown,
): Removal {
  let count = 0;
  const keys: string[] = [];
  const visit = (node: unknown, key: string | undefined): unknown => {
    if (Array.isArray(node)) return node.map((item) => visit(item, key));
    if (isObject(node)) {
      const out: JsonObject = {};
      for (const [k, field] of Object.entries(node)) out[k] = visit(field, k);
      return out;
    }
    const next = replace(key, node);
    if (next !== node) {
      count++;
      if (key !== undefined) keys.push(key);
    }
    return next;
  };
  return { value: visit(value, undefined), count, keys };
}

/**
 * In each array of three or more objects, a field with the same value in every row is kept in the
 * first row only. Empty columns are left to the null cause.
 */
function removeConstantColumns(value: unknown): Removal {
  let count = 0;
  const keys: string[] = [];
  const visit = (node: unknown): unknown => {
    if (isObject(node)) {
      const out: JsonObject = {};
      for (const [key, field] of Object.entries(node)) out[key] = visit(field);
      return out;
    }
    if (!Array.isArray(node)) return node;
    if (node.length < 3 || !node.every(isObject)) return node.map(visit);
    const rows = node as JsonObject[];
    const constant = new Set<string>();
    for (const key of Object.keys(rows[0]!)) {
      if (isEmpty(rows[0]![key])) continue;
      const first = JSON.stringify(rows[0]![key]);
      if (rows.every((row) => Object.hasOwn(row, key) && JSON.stringify(row[key]) === first))
        constant.add(key);
    }
    if (constant.size) {
      count += constant.size * (rows.length - 1);
      keys.push(...constant);
    }
    return rows.map((row, index) => {
      const out: JsonObject = {};
      for (const [key, field] of Object.entries(row)) {
        if (index > 0 && constant.has(key)) continue;
        out[key] = visit(field);
      }
      return out;
    });
  };
  return { value: visit(value), count, keys };
}

/**
 * Dotted key prefixes such as `order.customer.` that repeat: two or more keys share one, or it is
 * used three or more times.
 */
function repeatedPrefixes(value: unknown): Set<string> {
  const keysByPrefix = new Map<string, Set<string>>();
  const uses = new Map<string, number>();
  walkObjects(value, (node) => {
    for (const key of Object.keys(node)) {
      const prefix = dottedPrefix(key);
      if (prefix === undefined) continue;
      if (!keysByPrefix.has(prefix)) keysByPrefix.set(prefix, new Set());
      keysByPrefix.get(prefix)!.add(key);
      uses.set(prefix, (uses.get(prefix) ?? 0) + 1);
    }
  });
  const repeated = new Set<string>();
  for (const [prefix, keys] of keysByPrefix)
    if (keys.size >= 2 || (uses.get(prefix) ?? 0) >= 3) repeated.add(prefix);
  return repeated;
}

function dottedPrefix(key: string): string | undefined {
  const dot = key.lastIndexOf(".");
  if (dot <= 0 || dot === key.length - 1 || /\s/.test(key)) return undefined;
  return key.slice(0, dot + 1);
}

/**
 * Drops repeated prefixes from keys. In each object, a prefix whose short names would clash with
 * another key is grouped under its head instead (`Item.id`, `Item.name` → `Item: { id, name }`) when
 * that is shorter, and left alone when it isn't, so no field is lost.
 */
function removeDottedPrefixes(value: unknown): Removal | undefined {
  const prefixes = repeatedPrefixes(value);
  if (prefixes.size === 0) return undefined;
  let count = 0;
  const used = new Set<string>();
  const visit = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(visit);
    if (!isObject(node)) return node;
    const plan = prefixPlan(Object.keys(node), prefixes);
    const out: JsonObject = {};
    for (const [key, field] of Object.entries(node)) {
      const prefix = dottedPrefix(key);
      const action = prefix === undefined ? undefined : plan.get(prefix);
      if (prefix === undefined || action === undefined) {
        out[key] = visit(field);
        continue;
      }
      const short = key.slice(prefix.length);
      const head = prefix.slice(0, -1);
      if (action === "strip") out[short] = visit(field);
      else ((out[head] ??= {}) as JsonObject)[short] = visit(field);
      count++;
      used.add(head);
    }
    return out;
  };
  const renamed = visit(value);
  return count ? { value: renamed, count, keys: [...used] } : undefined;
}

/** For each repeated prefix among one object's keys: strip it, group its keys under its head, or neither. */
function prefixPlan(keys: string[], prefixes: Set<string>): Map<string, "strip" | "group"> {
  const byPrefix = new Map<string, string[]>();
  const names = new Map<string, number>();
  for (const key of keys) {
    const prefix = dottedPrefix(key);
    const name = prefix !== undefined && prefixes.has(prefix) ? key.slice(prefix.length) : key;
    names.set(name, (names.get(name) ?? 0) + 1);
    if (prefix === undefined || !prefixes.has(prefix)) continue;
    if (!byPrefix.has(prefix)) byPrefix.set(prefix, []);
    byPrefix.get(prefix)!.push(name);
  }
  const plan = new Map<string, "strip" | "group">();
  const taken = new Set(keys.filter((key) => !byPrefix.has(dottedPrefix(key) ?? "")));
  for (const [prefix, shorts] of byPrefix) {
    if (!shorts.every((short) => names.get(short) === 1)) continue;
    plan.set(prefix, "strip");
    for (const short of shorts) taken.add(short);
  }
  for (const [prefix, shorts] of byPrefix) {
    if (plan.has(prefix)) continue;
    const head = prefix.slice(0, -1);
    // `"head":{…}` costs the head, its quotes, a colon and two braces; each key saves the prefix.
    if (shorts.length * prefix.length <= head.length + 5 || taken.has(head)) continue;
    plan.set(prefix, "group");
    taken.add(head);
  }
  return plan;
}

/** Keys whose timestamps all sit at midnight, so they could be dates. */
function midnightKeys(value: unknown): Set<string> {
  const stats = new Map<string, { all: number; midnight: number }>();
  const visit = (node: unknown, key: string | undefined) => {
    if (Array.isArray(node)) for (const item of node) visit(item, key);
    else if (isObject(node)) for (const [k, field] of Object.entries(node)) visit(field, k);
    else if (typeof node === "string" && key !== undefined && TIMESTAMP.test(node)) {
      const stat = stats.get(key) ?? { all: 0, midnight: 0 };
      stat.all++;
      if (MIDNIGHT.test(node)) stat.midnight++;
      stats.set(key, stat);
    }
  };
  visit(value, undefined);
  const keys = new Set<string>();
  for (const [key, stat] of stats) if (stat.midnight === stat.all) keys.add(key);
  return keys;
}

/** A number with more than four decimals, rounded to two (or two significant digits below 1). */
function round(n: number): number {
  const text = String(n);
  const fraction = text.split(".")[1];
  if (!fraction || fraction.length < 5 || /e/i.test(text)) return n;
  const digits = Math.abs(n) >= 1 ? 2 : Math.max(2, -Math.floor(Math.log10(Math.abs(n))) + 2);
  return Number(n.toFixed(Math.min(digits, 10)));
}

/** Null, an empty string, an empty array or an empty object. */
function isEmpty(value: unknown): boolean {
  if (value === null || value === "") return true;
  if (Array.isArray(value)) return value.length === 0;
  return isObject(value) && Object.keys(value).length === 0;
}

function isUuidValue(value: unknown): boolean {
  return (
    (typeof value === "string" && UUID.test(value)) ||
    (Array.isArray(value) &&
      value.length > 0 &&
      value.every((item) => typeof item === "string" && UUID.test(item)))
  );
}

function uuidCount(value: unknown): number {
  return Array.isArray(value) ? value.length : 1;
}

/**
 * Whether any listed tool takes an id: a `format: "uuid"` or UUID-shaped `pattern`, or a property
 * named like `id`, `orderId` or `order_ids`, at any depth of its input schema.
 */
export function acceptsIds(tools: readonly McpTool[]): boolean {
  for (const tool of tools) {
    const stack: unknown[] = [tool.inputSchema];
    while (stack.length) {
      const schema = stack.pop();
      if (!isObject(schema)) continue;
      if (
        schema.format === "uuid" ||
        (typeof schema.pattern === "string" && /[\da-f]\{8\}/i.test(schema.pattern))
      )
        return true;
      if (isObject(schema.properties)) {
        for (const [key, child] of Object.entries(schema.properties)) {
          if (ID_PROPERTY.test(key)) return true;
          stack.push(child);
        }
      }
      for (const keyword of ["items", "anyOf", "oneOf", "allOf"]) {
        const child = schema[keyword];
        if (Array.isArray(child)) stack.push(...child);
        else if (child) stack.push(child);
      }
    }
  }
  return false;
}

/** Count JSON whitespace without changing number or string spellings. */
function indentation(parts: Part[]) {
  let chars = 0;
  let lines = 0;
  for (const part of parts) {
    const text = part.text;
    if (text === undefined) continue;
    let quoted = false;
    for (let index = 0; index < text.length; index++) {
      const char = text[index];
      if (quoted && char === "\\") index++;
      else if (char === '"') quoted = !quoted;
      else if (!quoted && (char === " " || char === "\t" || char === "\r" || char === "\n")) {
        chars++;
        if (char === "\n" || (char === "\r" && text[index + 1] !== "\n")) lines++;
      }
    }
  }
  return { chars, lines };
}

function walkObjects(value: unknown, visit: (node: JsonObject) => void): void {
  if (Array.isArray(value)) for (const item of value) walkObjects(item, visit);
  else if (isObject(value)) {
    visit(value);
    for (const field of Object.values(value)) walkObjects(field, visit);
  }
}

function isObject(value: unknown): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function size(value: unknown): number {
  return JSON.stringify(value)?.length ?? 0;
}
