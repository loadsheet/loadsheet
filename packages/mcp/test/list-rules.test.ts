import { expect, test } from "vite-plus/test";
import { listRuleFixtures } from "../src/list-rules.fixtures.ts";
import { listAdvice } from "../src/list-rules.ts";
import { MCP_SESSION_SENTINEL } from "../src/session-fixtures.ts";
import type { McpTool, McpToolList } from "../src/types.ts";

const fixtures = listRuleFixtures(MCP_SESSION_SENTINEL);

const RULES = [
  "list/description-no-when",
  "list/output-dotted-keys",
  "list/output-mixed-keys",
  "list/output-open-object",
  "list/concept-spellings",
  "list/no-instructions",
];

const rules = (list: McpToolList) => [...new Set(listAdvice(list).map((advice) => advice.rule))];

test("every list rule has a failing and a passing fixture, and nothing else is there", () => {
  expect(Object.keys(fixtures).sort()).toEqual(
    RULES.flatMap((rule) => [`${rule} fail`, `${rule} pass`]).sort(),
  );
});

for (const rule of RULES) {
  test(`${rule}: the failing fixture trips only this rule, at info`, () => {
    const advice = listAdvice(fixtures[`${rule} fail`]!);
    expect(advice.length).toBeGreaterThan(0);
    expect(advice.every((item) => item.rule === rule && item.severity === "info")).toBe(true);
    for (const item of advice) {
      expect(item.message).toMatch(/^[^\n]+\.$/);
      expect(item.fix.length).toBeGreaterThan(0);
    }
  });

  test(`${rule}: the passing fixture trips no list rule`, () => {
    expect(listAdvice(fixtures[`${rule} pass`]!)).toEqual([]);
  });
}

test("description-no-when names the tool and points at its description", () => {
  expect(listAdvice(fixtures["list/description-no-when fail"]!)).toEqual([
    expect.objectContaining({ tool: "find_invoices", pointer: "/description" }),
  ]);
});

const described = (description: string | undefined): McpToolList => ({
  tools: [{ name: "t", ...(description === undefined ? {} : { description }) }],
});

test.each([
  "Use this when the user asks about invoices.",
  "Searches invoices.\n\nWHEN TO USE: a customer asks for a bill.",
  "Lists invoices. Call this before get_invoice.",
  "Reads one invoice. If you need several, call find_invoices.",
  "You must call find_invoices before this tool.",
  "Prefer this over the export tool for one customer.",
])("description-no-when accepts %j", (description) => {
  expect(rules(described(description))).toEqual([]);
});

test.each([
  "Finds invoices.",
  "Ask any question about a repository and get an answer.",
  "You must call find_invoices first to get an id.",
  "",
  undefined,
])("description-no-when fires on %j", (description) => {
  expect(rules(described(description))).toEqual(["list/description-no-when"]);
});

const withOutput = (outputSchema: McpTool["outputSchema"]): McpToolList => ({
  tools: [{ name: "t", description: "Use this when testing.", outputSchema }],
});

test("output-dotted-keys reports the dotted names, nested ones too", () => {
  const advice = listAdvice(
    withOutput({
      type: "object",
      properties: {
        "order.id": { type: "string" },
        items: { type: "array", items: { type: "object", properties: { "line.sku": {} } } },
      },
    }),
  );
  expect(advice).toEqual([
    expect.objectContaining({
      rule: "list/output-dotted-keys",
      tool: "t",
      pointer: "/outputSchema",
      keys: ["line.sku", "order.id"],
      count: 2,
    }),
  ]);
});

test("output-mixed-keys reports the camelCase and snake_case names, not plain or marked ones", () => {
  const [advice] = listAdvice(
    withOutput({
      type: "object",
      properties: {
        id: {},
        _meta: {},
        __typename: {},
        createdAt: {},
        updated_at: {},
      },
    }),
  );
  expect(advice).toMatchObject({
    rule: "list/output-mixed-keys",
    keys: ["createdAt", "updated_at"],
    count: 2,
  });
  expect(advice!.message).toContain("2 key casing styles");
});

test("output-mixed-keys counts kebab-case as a style of its own", () => {
  expect(
    rules(withOutput({ type: "object", properties: { "created-at": {}, updatedAt: {} } })),
  ).toEqual(["list/output-mixed-keys"]);
});

test("a key name that isn't identifier-like is counted, never shown", () => {
  const advice = listAdvice(
    withOutput({
      type: "object",
      properties: { "a.b": {}, [`${MCP_SESSION_SENTINEL} with.spaces`]: {} },
    }),
  );
  expect(advice).toEqual([expect.objectContaining({ rule: "list/output-dotted-keys", count: 2 })]);
  expect(advice[0]!.keys).toBeUndefined();
  expect(JSON.stringify(advice)).not.toContain(MCP_SESSION_SENTINEL);
});

test("output-open-object points at the first open object and counts them all", () => {
  const advice = listAdvice(fixtures["list/output-open-object fail"]!);
  expect(advice).toEqual([
    expect.objectContaining({
      tool: "find_invoices",
      pointer: "/outputSchema/properties/invoices/items",
      count: 2,
    }),
  ]);
});

test.each([
  [{ type: "object" }, "/outputSchema"],
  [{ type: ["object", "null"], additionalProperties: {} }, "/outputSchema"],
  [{ type: "object", properties: {} }, "/outputSchema"],
])("output-open-object fires on %j", (schema, pointer) => {
  expect(listAdvice(withOutput(schema))).toEqual([
    expect.objectContaining({ rule: "list/output-open-object", pointer, count: 1 }),
  ]);
});

test.each([
  { type: "object", patternProperties: { "^x-": { type: "string" } } },
  { type: "object", anyOf: [{ properties: { a: {} } }] },
  { type: "object", $ref: "#/$defs/invoice" },
  { type: "object", additionalProperties: false },
  { type: "string" },
])("output-open-object leaves %j alone", (schema) => {
  expect(rules(withOutput(schema))).toEqual([]);
});

const inputs = (...tools: Record<string, unknown>[]): McpToolList => ({
  tools: tools.map((properties, index) => ({
    name: `tool_${index}`,
    description: "Use this when testing.",
    inputSchema: { type: "object", properties },
  })),
});

test("concept-spellings reports each spelling of one concept across tools, at server level", () => {
  const advice = listAdvice(
    inputs({ organizationId: {} }, { organization_id: {} }, { OrganizationID: {}, orgId: {} }),
  );
  expect(advice).toEqual([
    {
      rule: "list/concept-spellings",
      severity: "info",
      message: "3 tools spell one input parameter 3 different ways.",
      fix: expect.any(String),
      keys: ["OrganizationID", "organizationId", "organization_id"],
      count: 3,
    },
  ]);
});

test("concept-spellings reads nested input parameters", () => {
  expect(
    rules(inputs({ filter: { type: "object", properties: { page_size: {} } } }, { pageSize: {} })),
  ).toEqual(["list/concept-spellings"]);
});

test("concept-spellings needs two tools: one tool with two spellings, or one spelling everywhere, is fine", () => {
  expect(rules(inputs({ userId: {}, user_id: {} }))).toEqual([]);
  expect(rules(inputs({ userId: {} }, { userId: {} }, { userId: {} }))).toEqual([]);
});

test("concept-spellings leaves abbreviations alone", () => {
  expect(rules(inputs({ orgId: {} }, { organizationId: {} }))).toEqual([]);
});

test("no-instructions fires only when the server sent initialize", () => {
  const tools = [{ name: "t", description: "Use this when testing." }];
  expect(rules({ tools })).toEqual([]);
  expect(rules({ initialize: {}, tools })).toEqual(["list/no-instructions"]);
  expect(rules({ initialize: { instructions: "  \n" }, tools })).toEqual(["list/no-instructions"]);
  expect(listAdvice({ initialize: {}, tools })[0]).not.toHaveProperty("tool");
});
