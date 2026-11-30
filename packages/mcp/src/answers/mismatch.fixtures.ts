import type { McpCall, McpSession, McpTool } from "../types.ts";

/** One answer and the mismatch advice it should get, or none. */
export interface AnswerMismatchCase {
  call: McpCall;
  expect?: { pointer: string; keys?: string[]; count: number; paging: boolean };
}

export const answerMismatchTools: McpTool[] = [
  {
    name: "list_products",
    description: "Use this to list the products in a catalog, a page at a time.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: { page: { type: "integer" }, pageSize: { type: "integer", default: 2 } },
    },
  },
  {
    name: "ask_wiki",
    description: "Ask a question about a repository's wiki.",
    annotations: { readOnlyHint: true },
    inputSchema: {
      type: "object",
      properties: { question: { type: "string" } },
      required: ["question"],
    },
    outputSchema: { type: "object", properties: { result: { type: "string" } } },
  },
];

/**
 * Synthetic answers with both text and `structuredContent`, shaped after a paged product list
 * that keeps its paging keys out of the text and after DeepWiki, whose text is its
 * `structuredContent.result`. `S` is `MCP_SESSION_SENTINEL`; every value carries it.
 */
export function answerMismatchCases(S: string) {
  const products = [1, 2].map((n) => ({ sku: `${S}-${n}`, name: `${S} product ${n}` }));
  const call = (text: string, structuredContent: unknown, name = "list_products"): McpCall => ({
    name,
    arguments: { query: S },
    result: {
      content: [{ type: "text", text }],
      ...(structuredContent === undefined ? {} : { structuredContent }),
    },
  });
  const wiki = `## Answer\n\nThe ${S} store records each read in a dependency map.`;
  return {
    // Dropped keys.
    "paging keys only in structuredContent": {
      call: call(JSON.stringify({ products }, null, 2), {
        products,
        hasMore: true,
        page: 1,
        pageSize: 2,
      }),
      expect: {
        pointer: "/structuredContent/hasMore",
        keys: ["hasMore", "page", "pageSize"],
        count: 3,
        paging: true,
      },
    },
    "text is the list, cursor left out": {
      call: call(JSON.stringify(products), { items: products, nextCursor: `${S}-next` }),
      expect: {
        pointer: "/structuredContent/nextCursor",
        keys: ["nextCursor"],
        count: 1,
        paging: true,
      },
    },
    "nested cursor left out": {
      call: call(JSON.stringify({ data: products, pagination: { page: 1 } }), {
        data: products,
        pagination: { page: 1, nextCursor: `${S}-next` },
      }),
      expect: {
        pointer: "/structuredContent/pagination/nextCursor",
        keys: ["nextCursor"],
        count: 1,
        paging: true,
      },
    },
    "prose summary without the cursor": {
      call: call(`Found 2 products for ${S}.`, { products, total: 2, cursor: `${S}-next` }),
      expect: { pointer: "/structuredContent/cursor", keys: ["cursor"], count: 1, paging: true },
    },
    "a plain key left out": {
      call: call(JSON.stringify({ name: `${S} store` }), { name: `${S} store`, region: `${S}-eu` }),
      expect: { pointer: "/structuredContent/region", keys: ["region"], count: 1, paging: false },
    },
    "a key name that could carry data": {
      call: call(JSON.stringify({ name: `${S} store` }), {
        name: `${S} store`,
        [`${S} note`]: `${S}-note`,
      }),
      expect: { pointer: "/structuredContent", count: 1, paging: false },
    },
    // The text carries everything.
    "DeepWiki: text is structuredContent.result": {
      call: call(wiki, { result: wiki }, "ask_wiki"),
    },
    "text only": {
      call: call(`${S} has no products.`, undefined),
    },
    "text is the JSON of structuredContent": {
      call: call(JSON.stringify({ products, hasMore: false }), { products, hasMore: false }),
    },
    "prose that says there is more": {
      call: call(`Showing 2 of 9 products for ${S}. More results: pass cursor ${S}-next.`, {
        products,
        hasMore: true,
        cursor: `${S}-next`,
        total: 9,
      }),
    },
    "a null cursor": {
      call: call(JSON.stringify({ products }), { products, nextCursor: null }),
    },
    "error answer": {
      call: {
        name: "list_products",
        arguments: { page: S },
        result: { isError: true, content: [{ type: "text", text: `Page ${S} is not a number.` }] },
      },
    },
  } satisfies Record<string, AnswerMismatchCase>;
}

/** Every case as one session, for `mcpSessionFixtures` and its privacy sentinel test. */
export function answerMismatchFixtures(S: string): Record<string, McpSession> {
  return {
    "answer-mismatch": {
      tools: answerMismatchTools,
      calls: Object.values(answerMismatchCases(S)).map((c) => c.call),
    },
  };
}
