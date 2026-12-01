import { answerCauseSession } from "./answers/causes.fixtures.ts";
import { answerErrorFixtures } from "./answers/errors.fixtures.ts";
import { answerMismatchFixtures } from "./answers/mismatch.fixtures.ts";
import { listRuleFixtures } from "./list-rules.fixtures.ts";
import type { McpSession } from "./types.ts";

/** Sits in every value a session fixture's calls carry; no report may contain it. */
export const MCP_SESSION_SENTINEL = "LOADSHEET_PRIVATE_VALUE";

const S = MCP_SESSION_SENTINEL;

const orders = [1, 2, 3].map((n) => ({
  id: `${S}-${n}`,
  status: "open",
  note: null,
  total: 12.5 * n,
  customer: { name: `${S} customer ${n}` },
}));

/**
 * Synthetic sessions for tests. Every argument value, answer text, error text and structured value
 * carries `MCP_SESSION_SENTINEL`; tool names, key names and descriptions don't, since reports name them.
 */
export const mcpSessionFixtures = {
  orders: {
    initialize: {
      protocolVersion: "2025-06-18",
      serverInfo: { name: "orders-fixture", version: "1" },
      instructions: "Look up orders. Call search_orders before get_order.",
    },
    tools: [
      {
        name: "search_orders",
        description: "Use this to find orders by customer name. Returns up to `limit` orders.",
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: "object",
          properties: {
            query: { type: "string", description: "Customer name." },
            limit: { type: "integer", default: 3 },
          },
          required: ["query"],
        },
        outputSchema: {
          type: "object",
          properties: {
            orders: { type: "array", items: { type: "object" } },
            hasMore: { type: "boolean" },
          },
        },
      },
      {
        name: "get_order",
        description: "Get one order by id.",
        annotations: { readOnlyHint: true },
        inputSchema: {
          type: "object",
          properties: { id: { type: "string" } },
          required: ["id"],
        },
      },
    ],
    calls: [
      {
        name: "search_orders",
        arguments: { query: S, limit: 3 },
        result: {
          content: [{ type: "text", text: JSON.stringify({ orders }, null, 2) }],
          structuredContent: { orders, hasMore: true, cursor: `${S}-cursor` },
        },
      },
      {
        name: "get_order",
        arguments: { id: `${S}-404` },
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: `[GET] "https://api.example.com/orders/${S}-404": 404 Not Found`,
            },
          ],
        },
      },
      {
        name: "get_order",
        arguments: { id: `${S}-1` },
        result: {
          content: [{ type: "text", text: `Order ${S}-1 is open.` }],
          _meta: { trace: S },
        },
      },
      {
        name: "unlisted_tool",
        arguments: { anything: S },
        result: { structuredContent: { value: S } },
      },
    ],
  },
  "answer-causes": answerCauseSession(S),
  ...listRuleFixtures(S),
  ...answerErrorFixtures(S),
  ...answerMismatchFixtures(S),
} satisfies Record<string, McpSession>;
