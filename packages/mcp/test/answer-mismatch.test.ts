import { expect, test } from "vite-plus/test";
import { answerMismatchAdvice } from "../src/answers/mismatch.ts";
import { answerMismatchCases, answerMismatchTools } from "../src/answers/mismatch.fixtures.ts";
import { MCP_SESSION_SENTINEL } from "../src/session-fixtures.ts";

const context = { tools: answerMismatchTools };

for (const [name, { call, ...rest }] of Object.entries(answerMismatchCases(MCP_SESSION_SENTINEL))) {
  const expected = "expect" in rest ? rest.expect : undefined;
  test(`${name}: ${expected ? "text-structured-mismatch" : "no advice"}`, () => {
    const advice = answerMismatchAdvice(call, context);
    if (!expected) {
      expect(advice).toEqual([]);
      return;
    }
    expect(advice).toHaveLength(1);
    const [only] = advice;
    expect(only).toEqual({
      rule: "answer/text-structured-mismatch",
      severity: "info",
      tool: call.name,
      pointer: expected.pointer,
      message: expect.stringMatching(expected.paging ? /paging keys/ : /^The text leaves out keys/),
      fix: expect.any(String),
      ...("keys" in expected ? { keys: expected.keys } : {}),
      count: expected.count,
    });
    expect(JSON.stringify(advice)).not.toContain(MCP_SESSION_SENTINEL);
  });
}

test("a number written elsewhere in JSON text doesn't stand in for a dropped total", () => {
  const items = [{ id: 7 }, { id: 9 }];
  const advice = answerMismatchAdvice(
    {
      name: "list_products",
      result: {
        content: [{ type: "text", text: JSON.stringify(items) }],
        structuredContent: { items, total: 9 },
      },
    },
    context,
  );
  expect(advice).toMatchObject([{ keys: ["total"], pointer: "/structuredContent/total" }]);
});

test("several text items are read one by one", () => {
  const advice = answerMismatchAdvice(
    {
      name: "list_products",
      result: {
        content: [
          { type: "text", text: JSON.stringify({ items: [1, 2] }) },
          { type: "text", text: JSON.stringify({ hasMore: true }) },
        ],
        structuredContent: { items: [1, 2], hasMore: true },
      },
    },
    context,
  );
  expect(advice).toEqual([]);
});

test("paging prose can carry a flag or total but not a continuation token", () => {
  const advice = answerMismatchAdvice(
    {
      name: "list_products",
      result: {
        content: [{ type: "text", text: "Showing 2 of 9 products. See next cursor." }],
        structuredContent: { total: 9, hasMore: true, nextCursor: "opaque-token" },
      },
    },
    context,
  );
  expect(advice).toMatchObject([
    { keys: ["nextCursor"], pointer: "/structuredContent/nextCursor" },
  ]);
});
