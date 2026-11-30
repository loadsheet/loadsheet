import type { McpJsonSchema, McpSession, McpTool } from "./types.ts";

const findInvoices = {
  name: "find_invoices",
  description: "Use this to find a customer's invoices. Returns up to `limit` invoices.",
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: "object",
    properties: { customerId: { type: "string" }, limit: { type: "integer" } },
    required: ["customerId"],
  },
  outputSchema: {
    type: "object",
    properties: {
      invoices: {
        type: "array",
        items: {
          type: "object",
          properties: { invoiceId: { type: "string" }, totalAmount: { type: "number" } },
        },
      },
      nextCursor: { type: "string" },
    },
  },
} satisfies McpTool;

const getInvoice = {
  name: "get_invoice",
  description: "Call this after find_invoices to read one invoice in full.",
  annotations: { readOnlyHint: true },
  inputSchema: {
    type: "object",
    properties: { customerId: { type: "string" }, invoiceId: { type: "string" } },
    required: ["customerId", "invoiceId"],
  },
} satisfies McpTool;

const output = (properties: McpJsonSchema): McpTool => ({
  ...findInvoices,
  outputSchema: { type: "object", properties },
});

/**
 * One server that trips no `list/*` rule, with `find_invoices` and `get_invoice` swapped for the
 * variants given. Its calls carry the sentinel everywhere a value can sit.
 */
function invoices(
  sentinel: string,
  change: { instructions?: string | null; find?: McpTool; get?: McpTool } = {},
): McpSession {
  const S = sentinel;
  const instructions =
    change.instructions === undefined
      ? "Look up invoices. Call find_invoices before get_invoice."
      : change.instructions;
  return {
    initialize: {
      protocolVersion: "2025-06-18",
      serverInfo: { name: "invoices-fixture", version: "1" },
      ...(instructions === null ? {} : { instructions }),
    },
    tools: [change.find ?? findInvoices, change.get ?? getInvoice],
    calls: [
      {
        name: "find_invoices",
        arguments: { customerId: S },
        result: {
          content: [{ type: "text", text: `Found 1 invoice for ${S}.` }],
          structuredContent: { invoices: [{ invoiceId: `${S}-1`, totalAmount: 12.5 }] },
        },
      },
      {
        name: "get_invoice",
        arguments: { customerId: S, invoiceId: `${S}-404` },
        result: {
          isError: true,
          content: [
            {
              type: "text",
              text: `No invoice ${S}-404. Call find_invoices to list the customer's invoices.`,
            },
          ],
        },
      },
    ],
  };
}

/**
 * A failing and a passing session for each `list/*` rule, keyed `<rule> fail` and `<rule> pass`.
 * Each failing one trips only its rule, and no passing one trips any. Takes the privacy sentinel
 * so `session-fixtures.ts` can spread them into `mcpSessionFixtures` without an import cycle.
 */
export function listRuleFixtures(sentinel: string): Record<string, McpSession> {
  const S = sentinel;
  return {
    "list/description-no-when fail": invoices(S, {
      find: { ...findInvoices, description: "Finds a customer's invoices." },
    }),
    "list/description-no-when pass": invoices(S, {
      find: {
        ...findInvoices,
        description:
          "Finds a customer's invoices. Use it before get_invoice, which needs an invoice id.",
      },
    }),
    "list/output-dotted-keys fail": invoices(S, {
      find: output({ "invoice.id": { type: "string" }, "invoice.total": { type: "number" } }),
    }),
    "list/output-dotted-keys pass": invoices(S, {
      find: output({
        invoice: {
          type: "object",
          properties: { id: { type: "string" }, total: { type: "number" } },
        },
      }),
    }),
    "list/output-mixed-keys fail": invoices(S, {
      find: output({
        invoiceId: { type: "string" },
        total_amount: { type: "number" },
        dueDate: { type: "string" },
      }),
    }),
    "list/output-mixed-keys pass": invoices(S, {
      find: output({
        invoiceId: { type: "string" },
        totalAmount: { type: "number" },
        _meta: { type: "object", properties: { pageSize: { type: "integer" } } },
      }),
    }),
    "list/output-open-object fail": invoices(S, {
      find: output({
        invoices: { type: "array", items: { type: "object" } },
        totals: { type: "object", additionalProperties: true },
      }),
    }),
    "list/output-open-object pass": invoices(S, {
      find: output({
        totals: { type: "object", additionalProperties: { type: "number" } },
        empty: { type: "object", additionalProperties: false },
      }),
    }),
    "list/concept-spellings fail": invoices(S, {
      get: {
        ...getInvoice,
        inputSchema: {
          type: "object",
          properties: { customer_id: { type: "string" }, invoiceId: { type: "string" } },
        },
      },
    }),
    "list/concept-spellings pass": invoices(S, {
      get: {
        ...getInvoice,
        inputSchema: {
          type: "object",
          // `custId` is the same concept abbreviated, which this rule leaves alone.
          properties: { custId: { type: "string" }, invoiceId: { type: "string" } },
        },
      },
    }),
    "list/no-instructions fail": invoices(S, { instructions: null }),
    "list/no-instructions pass": invoices(S, {
      instructions: "Look up invoices. Call find_invoices first.",
    }),
  };
}
