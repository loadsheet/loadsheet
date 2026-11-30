import { reportableKeys } from "../keys.ts";
import type { McpAdvice, McpAnswerContext, McpCall } from "../types.ts";
import { answerText } from "./answer.ts";

/** Keys that tell the model there is more to fetch, or how much there is. */
const PAGING_KEY =
  /^(?:has_?more|has_?next(?:_?page)?|next_?cursor|cursor|next|next_?page(?:_?token)?|page(?:_?token)?|page_?size|per_?page|offset|next_?offset|limit|total|total_?count|total_?pages|truncated|is_?truncated|more|remaining|pagination|page_?info)$/i;
const PAGING_SUMMARY =
  /^(?:has_?more|has_?next(?:_?page)?|page_?size|per_?page|limit|total|total_?count|total_?pages|truncated|is_?truncated|more|remaining)$/i;

/** Prose that says there is more, standing in for a paging key. */
const MORE_TEXT =
  /\b(?:more results|next page|page \d+ of|showing \d+ of|of \d+ (?:results|total)|truncated|has_?more|next_?cursor|\d+ more)\b/i;

/** How deep the check follows objects both sides share. */
const MAX_DEPTH = 3;

/**
 * `answer/text-structured-mismatch`: keys `structuredContent` holds that the text leaves out, so a
 * client that puts only the text in the model's context loses them. Paging keys matter most: without
 * them the model never learns there is a next page.
 */
export function answerMismatchAdvice(call: McpCall, context: McpAnswerContext): McpAdvice[] {
  void context;
  const structured = call.result.structuredContent;
  const text = answerText(call.result);
  if (!text || !isRecord(structured)) return [];

  const parsed = textValues(call.result.content);
  // When the text is JSON, its keys can't stand in for a dropped key; only its string values are prose.
  const prose = parsed.length ? leafStrings(parsed, 10_000).join("\n") : text;
  const subtrees = jsonSubtrees(parsed);
  const dropped: { pointer: string[]; key: string }[] = [];
  const visit = (value: Record<string, unknown>, shown: unknown[], path: string[]) => {
    for (const [key, item] of Object.entries(value)) {
      if (item === null || item === undefined) continue;
      const here = shown
        .filter(isRecord)
        .filter((object) => key in object)
        .map((object) => object[key]);
      const nested = here.filter(isRecord);
      if (isRecord(item) && nested.length && path.length + 1 < MAX_DEPTH) {
        visit(item, nested, [...path, key]);
        continue;
      }
      if (here.length || carried(key, item, prose, subtrees, parsed.length > 0)) continue;
      dropped.push({ pointer: [...path, key], key });
    }
  };
  visit(structured, parsed, []);
  if (!dropped.length) return [];

  const paging = dropped.filter(({ key }) => PAGING_KEY.test(key));
  const keys = reportableKeys(dropped.map(({ key }) => key));
  const first = (paging[0] ?? dropped[0])!;
  const pointer = reportableKeys(first.pointer)
    ? `/structuredContent/${first.pointer.join("/")}`
    : "/structuredContent";
  return [
    {
      rule: "answer/text-structured-mismatch",
      severity: "info",
      tool: call.name,
      pointer,
      message: paging.length
        ? "The text leaves out paging keys that only structuredContent carries, so a client that shows the model only the text never learns there is more."
        : "The text leaves out keys that only structuredContent carries, so a client that shows the model only the text loses them.",
      fix: "Put every key the model needs in the text too, paging keys first, or make the text the JSON of structuredContent.",
      ...(keys ? { keys } : {}),
      count: dropped.length,
    },
  ];
}

/** Each text item, and the whole text, parsed as JSON where it parses. */
function textValues(content: McpCall["result"]["content"]): unknown[] {
  const texts = (content ?? [])
    .filter((item) => item?.type === "text" && typeof item.text === "string")
    .map((item) => item.text!);
  const values: unknown[] = [];
  for (const text of texts.length > 1 ? [texts.join("\n"), ...texts] : texts) {
    try {
      values.push(JSON.parse(text));
    } catch {
      // Prose; `carried` reads it as text.
    }
  }
  return values;
}

/** Every object and array in the text's JSON, serialized, to find a structured value the text moved. */
function jsonSubtrees(values: unknown[]): Set<string> {
  const out = new Set<string>();
  const stack = [...values];
  while (stack.length && out.size < 5_000) {
    const value = stack.pop();
    if (typeof value !== "object" || value === null) continue;
    out.add(JSON.stringify(value));
    stack.push(...Object.values(value));
  }
  return out;
}

/**
 * Whether the text carries a structured value under another shape: somewhere in the text's JSON,
 * quoted in its strings, or for a paging key, prose that says there is more. Prose text also
 * carries a value when it names the key or writes the number; the strings inside JSON text don't,
 * since an id or a name often holds the same digits.
 */
function carried(
  key: string,
  value: unknown,
  text: string,
  subtrees: Set<string>,
  json: boolean,
): boolean {
  if (typeof value === "object" && subtrees.has(JSON.stringify(value))) return true;
  if (typeof value === "string" && value && text.includes(value)) return true;
  if (
    PAGING_SUMMARY.test(key) &&
    (typeof value === "boolean" || typeof value === "number") &&
    MORE_TEXT.test(text)
  )
    return true;
  // A list or object written out another way: some of its strings appear in the text.
  if (leafStrings(value, 200).some((leaf) => leaf.length >= 4 && text.includes(leaf))) return true;
  if (json) return false;
  if (
    typeof value === "number" &&
    new RegExp(`(?<![\\d.])${String(value).replace(".", "\\.")}(?![\\d.])`).test(text)
  )
    return true;
  return (!PAGING_KEY.test(key) || PAGING_SUMMARY.test(key)) && namesKey(key, text);
}

/** The key as a word, in any case, with `_`, `-` or a camelCase break read as a space. */
function namesKey(key: string, text: string): boolean {
  const words = key
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .split(/[\s_.-]+/)
    .filter(Boolean)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!words.length) return false;
  return new RegExp(`(?<![\\w])${words.join("[\\s_-]?")}(?![\\w])`, "i").test(text);
}

/** The strings inside a value, up to `limit` of them. */
function leafStrings(value: unknown, limit: number, out: string[] = []): string[] {
  if (out.length >= limit) return out;
  if (typeof value === "string") out.push(value);
  else if (typeof value === "object" && value !== null)
    for (const item of Object.values(value)) leafStrings(item, limit, out);
  return out;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
