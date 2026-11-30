import { reportableKeys } from "./keys.ts";
import { isSchema, walkSchema } from "./schema.ts";
import type { McpAdvice, McpJsonSchema, McpTool, McpToolList } from "./types.ts";

/**
 * Phrases that tell the model when to pick a tool: "use this when", "call it before", "if you
 * need", "when the user asks". A precondition such as "you must call X first" doesn't count.
 */
const WHEN =
  /\bwhen to use\b|^(use (this|it|when|to|for)|call (this|when|it)|when |if you|for (questions|requests|when)|best for|prefer)|\b(use|call) (this|it)( tool| function)? (when|to|for|before|after|instead|if|first)\b|\buse when\b|\b(must|should) (call|use) (this|it)( tool| function)? (before|after|first|when)\b|\bmust call\b[^.]{0,80}\bbefore\b|\buse [^.]{1,40} (instead|first)\b|\bif you need\b|\bwhen (you|the user|users) (need|want|ask)/i;

/** The `list/*` rules on a server's `initialize` and `tools/list`, such as `list/description-no-when`. */
export function listAdvice(list: McpToolList): McpAdvice[] {
  return [
    ...noInstructions(list),
    ...list.tools.flatMap((tool) => [
      ...descriptionNoWhen(tool),
      ...outputKeyAdvice(tool),
      ...outputOpenObject(tool),
    ]),
    ...conceptSpellings(list.tools),
  ];
}

function noInstructions(list: McpToolList): McpAdvice[] {
  if (!list.initialize || list.initialize.instructions?.trim()) return [];
  return [
    {
      rule: "list/no-instructions",
      severity: "info",
      message: "The server's initialize result has no instructions.",
      fix: "Add `instructions` to the initialize result: what the server is for, and which tool to call first.",
    },
  ];
}

function descriptionNoWhen(tool: McpTool): McpAdvice[] {
  if (WHEN.test(tool.description ?? "")) return [];
  return [
    {
      rule: "list/description-no-when",
      severity: "info",
      tool: tool.name,
      pointer: "/description",
      message: "The description never says when to use the tool.",
      fix: 'Add a sentence such as "Use this when …" naming the request or the step it fits, and the tool to call before or after it.',
    },
  ];
}

type KeyStyle = "dotted" | "snake" | "camel" | "kebab";

function keyStyle(key: string): KeyStyle | undefined {
  if (key.includes(".")) return "dotted";
  // `_meta` or `__typename` is one word with a marker, not snake_case.
  const word = key.replace(/^[_$]+|_+$/g, "");
  if (word.includes("_")) return "snake";
  if (/[a-z\d][A-Z]/.test(word)) return "camel";
  if (word.includes("-")) return "kebab";
  return undefined;
}

/** Every property name declared anywhere in a schema, in walk order, without duplicates. */
function propertyNames(schema: unknown): string[] {
  const names = new Set<string>();
  for (const node of walkSchema(schema)) {
    if (isSchema(node.schema.properties))
      for (const key of Object.keys(node.schema.properties)) names.add(key);
  }
  return [...names];
}

/** `keys` when every name may appear in a report, and always `count`. */
function keyFields(names: string[]): Pick<McpAdvice, "keys" | "count"> {
  const keys = reportableKeys(names);
  return keys ? { keys, count: keys.length } : { count: new Set(names).size };
}

function outputKeyAdvice(tool: McpTool): McpAdvice[] {
  const byStyle = new Map<KeyStyle, string[]>();
  for (const key of propertyNames(tool.outputSchema)) {
    const style = keyStyle(key);
    if (style) byStyle.set(style, [...(byStyle.get(style) ?? []), key]);
  }
  const advice: McpAdvice[] = [];
  const dotted = byStyle.get("dotted");
  if (dotted)
    advice.push({
      rule: "list/output-dotted-keys",
      severity: "info",
      tool: tool.name,
      pointer: "/outputSchema",
      message:
        "The output schema has property names with dots, which read like paths into nested objects.",
      fix: "Nest the object instead of joining its keys with dots, or rename the keys without dots.",
      ...keyFields(dotted),
    });
  const styles = [...byStyle].filter(([style]) => style !== "dotted");
  if (styles.length > 1)
    advice.push({
      rule: "list/output-mixed-keys",
      severity: "info",
      tool: tool.name,
      pointer: "/outputSchema",
      message: `The output schema mixes ${styles.length} key casing styles (${styles
        .map(([style]) => style)
        .join(", ")}).`,
      fix: "Spell every output key in one style, the one the input parameters use.",
      ...keyFields(styles.flatMap(([, keys]) => keys)),
    });
  return advice;
}

/** An object schema that says nothing about its keys: no properties and no typed map. */
function isOpenObject(schema: McpJsonSchema): boolean {
  const type = schema.type;
  if (type !== "object" && !(Array.isArray(type) && type.includes("object"))) return false;
  if (isSchema(schema.properties) && Object.keys(schema.properties).length > 0) return false;
  if (isSchema(schema.patternProperties) && Object.keys(schema.patternProperties).length > 0)
    return false;
  for (const keyword of ["$ref", "anyOf", "oneOf", "allOf", "if"])
    if (schema[keyword] !== undefined) return false;
  const extra = schema.additionalProperties;
  return (
    extra === undefined || extra === true || (isSchema(extra) && Object.keys(extra).length === 0)
  );
}

function outputOpenObject(tool: McpTool): McpAdvice[] {
  const pointers = [...walkSchema(tool.outputSchema)]
    .filter((node) => isOpenObject(node.schema))
    .map((node) => `/outputSchema${node.pointer}`);
  if (pointers.length === 0) return [];
  return [
    {
      rule: "list/output-open-object",
      severity: "info",
      tool: tool.name,
      pointer: pointers[0],
      message:
        pointers.length === 1
          ? "The output schema has an object with no properties, so the model can't know its shape."
          : `The output schema has ${pointers.length} objects with no properties, so the model can't know their shape.`,
      fix: "List the object's `properties`, or type its values with `additionalProperties` when it is a map.",
      count: pointers.length,
    },
  ];
}

/** A key's words, lowercased: `organizationId`, `organization_id` and `OrganizationID` give `organization id`. */
function concept(key: string): string {
  return key
    .replace(/([a-z\d])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .toLowerCase()
    .split(/[\s_.-]+/)
    .filter(Boolean)
    .join(" ");
}

function conceptSpellings(tools: readonly McpTool[]): McpAdvice[] {
  const concepts = new Map<string, Map<string, Set<string>>>();
  for (const tool of tools) {
    for (const key of propertyNames(tool.inputSchema)) {
      const words = concept(key);
      if (!words) continue;
      const spellings = concepts.get(words) ?? new Map<string, Set<string>>();
      concepts.set(words, spellings.set(key, (spellings.get(key) ?? new Set()).add(tool.name)));
    }
  }
  const advice: McpAdvice[] = [];
  for (const spellings of concepts.values()) {
    const toolCount = new Set([...spellings.values()].flatMap((names) => [...names])).size;
    if (spellings.size < 2 || toolCount < 2) continue;
    advice.push({
      rule: "list/concept-spellings",
      severity: "info",
      message: `${toolCount} tools spell one input parameter ${spellings.size} different ways.`,
      fix: "Give the parameter one spelling in every tool, so the model doesn't have to guess which one each tool takes.",
      ...keyFields([...spellings.keys()]),
    });
  }
  return advice;
}
