import { readFileSync } from "node:fs";
import { expect, test } from "vite-plus/test";
import { claudeTokens, MCP_CHARS_PER_TOKEN, mcpBudget, mcpReport } from "../src/index.ts";
import { mcpSessionFixtures } from "../src/session-fixtures.ts";

const session = mcpSessionFixtures.orders;
const read = (fixture: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${fixture}.json`, import.meta.url), "utf8"));

test("counts each tool's description, input and output schema in Claude tokens at 2.4", () => {
  // search_orders: 312 characters without its output schema, 71 of description, 149 of input
  // schema and 113 of output schema; get_order: 181, 20 and 73; instructions: 52.
  expect(mcpBudget(session)).toEqual({
    ratio: 2.4,
    instructions: 22,
    tools: [
      { tool: "search_orders", description: 30, inputSchema: 62, outputSchema: 47, total: 130 },
      { tool: "get_order", description: 8, inputSchema: 30, outputSchema: 0, total: 75 },
    ],
    total: 205,
    outputSchemas: 47,
  });
  expect(mcpReport(session).budget).toEqual(mcpBudget(session));
});

test("leaves output schemas and instructions out of the total", () => {
  const { outputSchema: _, ...entry } = session.tools[0]!;
  const withoutOutput = mcpBudget({ tools: [entry] });
  const withOutput = mcpBudget({ tools: [session.tools[0]!] });
  expect(withOutput.total).toBe(withoutOutput.total);
  expect(withOutput.outputSchemas).toBe(47);
  expect(mcpBudget({ tools: session.tools }).total).toBe(mcpBudget(session).total);
});

test("takes another ratio, such as ÷ 4", () => {
  expect(mcpBudget(session, 4)).toMatchObject({ ratio: 4, instructions: 13, total: 123 });
});

test("matches the measured budgets of recorded servers at 2.4", () => {
  // Measured with Claude's token counter: Nuxt 8,656, DeepWiki 536. Context7's committed
  // snapshot is older than the recorded session.
  expect(mcpBudget(read("nuxt")).total).toBe(8746);
  expect(mcpBudget(read("deepwiki"))).toMatchObject({ total: 553, outputSchemas: 138 });
});

test("claudeTokens rounds characters over a ratio", () => {
  expect(MCP_CHARS_PER_TOKEN).toEqual({
    list: 2.4,
    answer: 2.2,
    dottedPrefix: 1.6,
    uuid: 1.5,
    indent: 3.4,
  });
  expect(claudeTokens(24)).toBe(10);
  expect(claudeTokens(23, MCP_CHARS_PER_TOKEN.answer)).toBe(10);
  expect(claudeTokens(0)).toBe(0);
});
