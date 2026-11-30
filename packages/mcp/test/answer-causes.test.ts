import { describe, expect, test } from "vite-plus/test";
import { answerCauseFixtures, answerCauseTools } from "../src/answers/causes.fixtures.ts";
import { answerCauses, MCP_ANSWER_CAUSES } from "../src/answers/causes.ts";
import { MCP_SESSION_SENTINEL } from "../src/session-fixtures.ts";
import type { McpAnswerContext, McpCall, McpTool } from "../src/types.ts";
import { demoGenerator } from "./synth.ts";

const fixtures = answerCauseFixtures(MCP_SESSION_SENTINEL);
const context: McpAnswerContext = { tools: answerCauseTools };
const ids = (call: McpCall, ctx = context) => answerCauses(call, ctx).causes.map((c) => c.cause);
const textCall = (name: string, text: string): McpCall => ({
  name,
  result: { content: [{ type: "text", text }] },
});
const percent = (share: number) => Math.round(share * 1000) / 10;

test.each(['{"total":1.00}', '{"value":1e-6}', String.raw`{"text":"space \" here \u0061"}`])(
  "does not count compact JSON spellings as indentation: %s",
  (text) => {
    expect(answerCauses(textCall("search", text), context)).toEqual({
      causes: [],
      removable: { chars: 0, tokens: 0 },
    });
  },
);

test("counts only whitespace outside JSON strings", () => {
  const text = '{\r\n\t"note": "with spaces", "amount": 1e-6\r\n}';
  expect(answerCauses(textCall("search", text), context).causes).toMatchObject([
    { cause: "indent", chars: 8, count: 2 },
  ]);
});

describe("each cause", () => {
  for (const cause of MCP_ANSWER_CAUSES) {
    test(`${cause}: the fail fixture trips only ${cause}, the pass fixture nothing`, () => {
      const { pass, fail } = fixtures[cause];
      expect(ids(fail)).toEqual([cause]);
      expect(ids(pass)).toEqual([]);
      const [found] = answerCauses(fail, context).causes;
      expect(found!.chars).toBeGreaterThan(0);
      expect(found!.tokens).toBeGreaterThan(0);
      expect(found!.count).toBeGreaterThan(0);
      expect(JSON.stringify(found)).not.toContain(MCP_SESSION_SENTINEL);
    });
  }
});

test("each cause counts where it appears and names the keys it sits under", () => {
  const cause = (id: (typeof MCP_ANSWER_CAUSES)[number]) =>
    answerCauses(fixtures[id].fail, context).causes[0]!;
  expect(cause("dotted-prefix")).toMatchObject({ count: 3, keys: ["customer"] });
  expect(cause("uuid")).toMatchObject({ count: 3, keys: ["ref", "related"] });
  expect(cause("constant-column")).toMatchObject({ count: 2, keys: ["status"] });
  expect(cause("null")).toMatchObject({ count: 4, keys: ["alias", "extra", "note", "tags"] });
  expect(cause("decimals")).toMatchObject({ count: 2, keys: ["score", "total"] });
  expect(cause("midnight")).toMatchObject({ count: 2, keys: ["due"] });
  expect(cause("color")).toMatchObject({ count: 2, keys: ["color", "fill"] });
  expect(cause("indent").keys).toBeUndefined();
});

test("a UUID counts only when no listed tool takes an id, and never without the list", () => {
  const { fail } = fixtures.uuid;
  expect(ids(fail, {})).toEqual([]);
  const takesId = (inputSchema: McpTool["inputSchema"]): McpAnswerContext => ({
    tools: [...answerCauseTools, { name: "get", inputSchema }],
  });
  expect(
    ids(fail, takesId({ type: "object", properties: { orderId: { type: "string" } } })),
  ).toEqual([]);
  expect(ids(fail, takesId({ type: "object", properties: { ids: { type: "array" } } }))).toEqual(
    [],
  );
  expect(
    ids(fail, takesId({ type: "object", properties: { ref: { type: "string", format: "uuid" } } })),
  ).toEqual([]);
  expect(
    ids(fail, takesId({ type: "object", properties: { hidden: { type: "string" } } })),
  ).toEqual(["uuid"]);
});

test("a key that looks like data is counted, never named", () => {
  const call = textCall(
    "keyed_by_value",
    JSON.stringify({ [`${MCP_SESSION_SENTINEL} with spaces`]: null, note: null }),
  );
  const [cause] = answerCauses(call, context).causes;
  expect(cause).toMatchObject({ cause: "null", count: 2 });
  expect(cause!.keys).toBeUndefined();
});

test("dotted prefixes that would clash are grouped when that is shorter, so no field is lost", () => {
  const row = (n: number) => ({
    "order.id": `o${n}`,
    "order.name": `n${n}`,
    "vendor.id": `v${n}`,
    "a.id": `a${n}`,
    "line.kind": `k${n}`,
    "line.size": `s${n}`,
  });
  const rows = [1, 2, 3].map(row);
  const cause = answerCauses(textCall("clash", JSON.stringify(rows)), context).causes.find(
    (c) => c.cause === "dotted-prefix",
  );
  // Three keys want `id`: order is grouped, vendor and a would only grow, line is stripped.
  const after = [1, 2, 3].map((n) => ({
    order: { id: `o${n}`, name: `n${n}` },
    "vendor.id": `v${n}`,
    "a.id": `a${n}`,
    kind: `k${n}`,
    size: `s${n}`,
  }));
  expect(cause).toMatchObject({ count: 12, keys: ["line", "order"] });
  expect(cause!.chars).toBe(JSON.stringify(rows).length - JSON.stringify(after).length);
});

test("errors, prose and empty answers have no causes", () => {
  const none = { causes: [], removable: { chars: 0, tokens: 0 } };
  const error: McpCall = {
    name: "fails",
    result: {
      isError: true,
      content: [{ type: "text", text: JSON.stringify({ a: null }, null, 2) }],
    },
  };
  expect(answerCauses(error, context)).toEqual(none);
  expect(answerCauses(textCall("prose", "Order 4 is open. {not json}"), context)).toEqual(none);
  expect(answerCauses({ name: "empty", result: { content: [] } }, context)).toEqual(none);
});

test("structured content is measured when the answer has no text", () => {
  const call: McpCall = { name: "structured", result: { structuredContent: { a: 1, b: null } } };
  expect(answerCauses(call, context).causes).toMatchObject([{ cause: "null", chars: 9, count: 1 }]);
});

test("every JSON text item is measured, and a prose item beside it is skipped", () => {
  const item = JSON.stringify({ a: 1, b: null });
  const call: McpCall = {
    name: "items",
    result: {
      content: [
        { type: "text", text: item },
        { type: "text", text: "Two records." },
        { type: "text", text: item },
      ],
    },
  };
  expect(answerCauses(call, context).causes).toMatchObject([
    { cause: "null", chars: 18, count: 2 },
  ]);
});

describe("synthetic demo answers", () => {
  const generator = demoGenerator();
  const orders = generator.orders(20);
  const chart = generator.chart(52);
  const ordersCall = textCall("list_orders", JSON.stringify(orders, null, 2));
  const chartCall = textCall("stock_chart", JSON.stringify(chart, null, 2));
  const share = (call: McpCall, cause: string) =>
    percent(answerCauses(call, context).causes.find((c) => c.cause === cause)?.share ?? 0);
  const tokens = (call: McpCall, cause: string) =>
    answerCauses(call, context).causes.find((c) => c.cause === cause)?.tokens ?? 0;

  test("the generator is the one the research measured: same sizes", () => {
    // Claude's token counter: orders 6286 tokens indented, 5379 compact; chart 6455 and 4842.
    expect(JSON.stringify(orders, null, 2)).toHaveLength(11913);
    expect(JSON.stringify(orders)).toHaveLength(9430);
    expect(JSON.stringify(chart, null, 2)).toHaveLength(15395);
    expect(JSON.stringify(chart)).toHaveLength(8708);
  });

  test("order list: indentation is 14% of the tokens, as measured", () => {
    expect(Math.abs(share(ordersCall, "indent") - 14)).toBeLessThanOrEqual(3);
  });

  test("order list: UUID tokens are 33% of the measured answer", () => {
    // Against Claude's own count of the answer (6286) the UUID tokens match the report. The share
    // the report shows is over chars ÷ 2.2 (5415 tokens), and this answer runs 1.90 chars a token,
    // so every share of it reads 2.2 ÷ 1.9 = 1.16 times higher: 37.9%.
    expect(Math.abs(percent(tokens(ordersCall, "uuid") / 6286) - 33)).toBeLessThanOrEqual(3);
    expect(share(ordersCall, "uuid")).toBeCloseTo(37.9, 0);
  });

  test("order list: dotted prefixes are 14%, not the 44% the prototype measured", () => {
    // The prototype stripped prefixes without checking for clashes, so `Item.id`, `OrderLine.id` and
    // `Vendor.id` became one `id`, and two UUIDs and a null per row went with them: it removed 4424
    // characters where the whole answer holds 2200 characters of prefixes. Grouping the clashing
    // keys instead keeps every field: 1520 characters, which Claude counts as 772 tokens (12% of its
    // 6286), so 14% of the estimated answer.
    expect(share(ordersCall, "dotted-prefix")).toBeCloseTo(14, 0);
    expect(
      answerCauses(ordersCall, context).causes.find((c) => c.cause === "dotted-prefix"),
    ).toMatchObject({
      chars: 1520,
      keys: ["Item", "Location", "OrderLine", "Policy", "Vendor"],
    });
  });

  test("order list: every cause but color, and removable applies them in sequence", () => {
    const { causes, removable } = answerCauses(ordersCall, context);
    expect(causes.map((c) => c.cause).sort()).toEqual(
      ["constant-column", "decimals", "dotted-prefix", "indent", "midnight", "null", "uuid"].sort(),
    );
    const sum = causes.reduce((total, c) => total + c.chars, 0);
    expect(removable.chars).toBeLessThan(sum);
    expect(removable.chars).toBeGreaterThan(Math.max(...causes.map((c) => c.chars)));
    expect(removable.chars).toBeLessThan(11913);
  });

  test("stock chart: colors, decimals, midnight dates and indentation", () => {
    const { causes } = answerCauses(chartCall, context);
    expect(causes.map((c) => c.cause)).toEqual(["color", "decimals", "midnight", "indent"]);
    // Compacting removed 43% of the characters and 25% of Claude's tokens.
    expect(percent(causes.find((c) => c.cause === "indent")!.chars / 15395)).toBeCloseTo(43.4, 0);
    expect(Math.abs(share(chartCall, "indent") - 25)).toBeLessThanOrEqual(4);
  });
});

test("a pretty-printed documentation list, shaped like Nuxt's, is 15 to 35% indentation", () => {
  const pages = Array.from({ length: 12 }, (_, i) => ({
    title: `Guide page ${i + 1}`,
    path: `/docs/guide/page-${i + 1}`,
    description: `How to set up feature ${i + 1} in a demo app.`,
    navigation: { section: "Guide", order: i + 1 },
  }));
  const call = textCall("list-documentation-pages", JSON.stringify({ pages }, null, 2));
  const { causes } = answerCauses(call, context);
  expect(causes.map((c) => c.cause)).toEqual(["indent"]);
  const indent = percent(causes[0]!.share);
  expect(indent).toBeGreaterThanOrEqual(15);
  expect(indent).toBeLessThanOrEqual(35);
});

test("a cause never counts for more than the whole answer", () => {
  const ids = Array.from(
    { length: 40 },
    (_, i) => `${String(i).padStart(8, "0")}-0000-4000-8000-000000000000`,
  );
  const { causes, removable } = answerCauses(textCall("list_ids", JSON.stringify({ ids })), {
    tools: [],
  });
  const uuid = causes.find((c) => c.cause === "uuid")!;
  expect(uuid.share).toBeLessThanOrEqual(1);
  expect(removable.tokens).toBeLessThanOrEqual(uuid.tokens);
});
