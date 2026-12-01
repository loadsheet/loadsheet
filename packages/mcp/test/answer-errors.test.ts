import { expect, test } from "vite-plus/test";
import { answerErrorAdvice } from "../src/answers/errors.ts";
import { answerErrorCases, answerErrorTools } from "../src/answers/errors.fixtures.ts";
import { MCP_SESSION_SENTINEL } from "../src/session-fixtures.ts";
import type { McpCall } from "../src/types.ts";

const context = (call: McpCall, tools = answerErrorTools) => ({
  tools,
  ...(tools.find((tool) => tool.name === call.name)
    ? { tool: tools.find((tool) => tool.name === call.name)! }
    : {}),
});

for (const [name, { call, ...expected }] of Object.entries(
  answerErrorCases(MCP_SESSION_SENTINEL),
)) {
  test(`${name}: ${"rule" in expected ? expected.rule : "no advice"}`, () => {
    const advice = answerErrorAdvice(call, context(call));
    if (!("rule" in expected)) {
      expect(advice).toEqual([]);
      return;
    }
    expect(advice).toHaveLength(1);
    const [only] = advice;
    expect(only).toMatchObject({ rule: expected.rule, severity: "info", tool: call.name });
    expect(only!.message).toMatch(/^[A-Z][^.]*\.$/);
    expect(only!.fix.length).toBeGreaterThan(0);
    expect(only!.status).toBe("status" in expected ? expected.status : undefined);
    expect(JSON.stringify(advice)).not.toContain(MCP_SESSION_SENTINEL);
  });
}

test.each([
  ["[502] Upstream request returned HTTP 500", 502],
  ['[GET] "/api/orders": 503 Service Unavailable\nUpstream response:\n[404] Not Found', 503],
  ["Upstream response:\n[404] Not Found", 404],
  ["Upstream response:\n[502] Upstream request returned HTTP 500", 502],
])("reports the outer HTTP status for %j", (text, status) => {
  const call: McpCall = {
    name: "get_order",
    result: {
      isError: true,
      content: [{ type: "text", text }],
    },
  };
  expect(answerErrorAdvice(call, context(call))).toMatchObject([
    { rule: "answer/raw-http-error", status },
  ]);
});

test("naming a listed tool counts only when the session lists it", () => {
  const call: McpCall = {
    name: "get_order",
    result: {
      isError: true,
      content: [{ type: "text", text: "No such order. search_orders finds them." }],
    },
  };
  expect(answerErrorAdvice(call, context(call))).toEqual([]);
  expect(answerErrorAdvice(call, {}).map((a) => a.rule)).toEqual(["answer/error-no-next-step"]);
});

test("an error answer with no text gets error-no-next-step", () => {
  const call: McpCall = { name: "get_order", result: { isError: true, content: [] } };
  expect(answerErrorAdvice(call, context(call)).map((a) => a.rule)).toEqual([
    "answer/error-no-next-step",
  ]);
});

test("a structured-only error reads its structured content", () => {
  const call: McpCall = {
    name: "get_order",
    result: {
      isError: true,
      structuredContent: { statusCode: 500, message: "Internal Server Error" },
    },
  };
  expect(answerErrorAdvice(call, context(call))).toMatchObject([
    { rule: "answer/raw-http-error", status: 500 },
  ]);
});

test("a non-error JSON answer with a status field is not an error body", () => {
  const call: McpCall = {
    name: "get_order",
    result: {
      content: [{ type: "text", text: JSON.stringify({ id: "a", status: 404, total: 2 }) }],
    },
  };
  expect(answerErrorAdvice(call, context(call))).toEqual([]);
});
