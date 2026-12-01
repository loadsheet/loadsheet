import type { McpCall, McpSession, McpTool } from "../types.ts";

/** One answer and the error advice it should get: a rule and status, or none. */
export interface AnswerErrorCase {
  call: McpCall;
  rule?: "answer/raw-http-error" | "answer/error-no-next-step";
  status?: number;
}

export const answerErrorTools: McpTool[] = [
  {
    name: "get_order",
    description: "Get one order by id.",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: { id: { type: "string" } }, required: ["id"] },
  },
  {
    name: "search_orders",
    description: "Use this to find orders by customer name.",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
  {
    name: "fetch_page",
    description: "Fetch a web page as HTML.",
    annotations: { readOnlyHint: true },
    inputSchema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
  },
];

/**
 * Synthetic error answers in the shapes the research found, plus the raw shapes HTTP client
 * libraries and backends produce. `S` is `MCP_SESSION_SENTINEL`; every value carries it.
 */
export function answerErrorCases(S: string) {
  const error = (name: string, text: string, args: McpCall["arguments"] = { id: S }): McpCall => ({
    name,
    arguments: args,
    result: { isError: true, content: [{ type: "text", text }] },
  });
  const answer = (name: string, text: string, args: McpCall["arguments"] = { id: S }): McpCall => ({
    name,
    arguments: args,
    result: { content: [{ type: "text", text }] },
  });
  return {
    // The report's five shapes.
    "ofetch status line": {
      call: error("get_order", `[POST] "/api/demo/orders/${S}": 500 Server Error`),
      rule: "answer/raw-http-error",
      status: 500,
    },
    "value list": {
      call: error("search_orders", `[400] Unknown value "${S}". Its values: "open", "closed".`),
    },
    "too long, with steps": {
      call: error(
        "search_orders",
        `[400] This answer is 80223 characters for ${S}, over the limit; try these in order: a narrower query, then fewer fields.`,
      ),
    },
    "unexpected error": {
      call: error("get_order", "An unexpected error occurred."),
      rule: "answer/error-no-next-step",
    },
    "status then indented JSON": {
      call: error("get_order", `[400]\n{\n  "unknownSkus": [\n    "${S}"\n  ]\n}`),
      rule: "answer/error-no-next-step",
    },
    // Raw shapes from HTTP client libraries and backends.
    "axios message": {
      call: error("get_order", `Error: Request failed with status code 404 (${S})`),
      rule: "answer/raw-http-error",
      status: 404,
    },
    "HTTP status line": {
      call: error("get_order", `HTTP 503 Service Unavailable: ${S}`),
      rule: "answer/raw-http-error",
      status: 503,
    },
    "JSON error body": {
      call: error("get_order", JSON.stringify({ statusCode: 404, message: `${S} not found` })),
      rule: "answer/raw-http-error",
      status: 404,
    },
    "network failure": {
      call: error("get_order", `fetch failed: ECONNREFUSED ${S}`),
      rule: "answer/raw-http-error",
    },
    "HTML error page not marked as an error": {
      call: answer(
        "fetch_page",
        `<!DOCTYPE html><html><head><title>502 Bad Gateway</title></head><body><h1>502 Bad Gateway</h1><p>${S}</p></body></html>`,
        { url: S },
      ),
      rule: "answer/raw-http-error",
      status: 502,
    },
    "bare axios line not marked as an error": {
      call: answer("get_order", "Request failed with status code 429"),
      rule: "answer/raw-http-error",
      status: 429,
    },
    // @nuxtjs/mcp-toolkit's `[${statusCode}] ${message}` for an h3 error.
    "bracketed status and reason": {
      call: error("get_order", "[404] Not Found"),
      rule: "answer/raw-http-error",
      status: 404,
    },
    "bracketed status without a next step": {
      call: error("get_order", `[404] Deploy provider not found: ${S}`),
      rule: "answer/raw-http-error",
      status: 404,
    },
    "bracketed status with a next step": {
      call: error(
        "get_order",
        `[404] Documentation page not found: ${S}. Use search_orders to find pages by topic.`,
      ),
    },
    "successful answer with a bracketed ID": {
      call: {
        name: "get_order",
        arguments: { id: S },
        result: {
          content: [{ type: "text", text: `[500] Alpine Trail Jacket (${S})` }],
          structuredContent: { id: 500, name: "Alpine Trail Jacket" },
        },
      },
    },
    "list marker that isn't a status": {
      call: error("get_order", `[1] ${S} failed`),
      rule: "answer/error-no-next-step",
    },
    // Words that look like a next step and aren't.
    "re-check and unchecked": {
      call: error("get_order", `Order ${S} could not be re-checked; the record stays unchecked.`),
      rule: "answer/error-no-next-step",
    },
    "names only the called tool": {
      call: error("get_order", `get_order failed for ${S}.`),
      rule: "answer/error-no-next-step",
    },
    // Errors that say what to do.
    "names another listed tool": {
      call: error(
        "get_order",
        `Order ${S} not found. search_orders finds orders by customer name.`,
      ),
    },
    "raw line with a next step": {
      call: error(
        "get_order",
        `[GET] "/api/demo/orders/${S}": 404 Not Found. Call search_orders to find the id.`,
      ),
    },
    "JSON body with a next step": {
      call: error(
        "get_order",
        JSON.stringify({ statusCode: 400, message: `${S} is not an id; use search_orders first.` }),
      ),
    },
    // Answers that aren't errors.
    "plain answer": {
      call: {
        name: "get_order",
        arguments: { id: S },
        result: {
          content: [{ type: "text", text: `Order ${S} is open.` }],
          structuredContent: { id: S, status: "open" },
        },
      },
    },
    "docs page about HTTP errors": {
      call: answer(
        "fetch_page",
        `# Handling errors\n\nWhen the API is down you see "Request failed with status code 503" in ${S}.\nRetry after a minute.`,
        { url: S },
      ),
    },
    "web page without a status": {
      call: answer(
        "fetch_page",
        `<!doctype html><html><head><title>Demo orders</title></head><body>${S}</body></html>`,
        { url: S },
      ),
    },
  } satisfies Record<string, AnswerErrorCase>;
}

/** Every case as one session, for `mcpSessionFixtures` and its privacy sentinel test. */
export function answerErrorFixtures(S: string): Record<string, McpSession> {
  return {
    "answer-errors": {
      tools: answerErrorTools,
      calls: Object.values(answerErrorCases(S)).map((c) => c.call),
    },
  };
}
