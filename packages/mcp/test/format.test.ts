import { describe, expect, test } from "vite-plus/test";
import {
  checkMcpAnswer,
  checkMcpToolList,
  checkMcpToolResult,
  formatMcpFindings,
  mcpReport,
  normalizeSession,
} from "../src/index.ts";
import { MCP_SESSION_SENTINEL, mcpSessionFixtures } from "../src/session-fixtures.ts";

// Its text says nothing of the next page that structuredContent holds, which Codex and VS Code drop.
const paged = { content: [{ type: "text", text: "{}" }], structuredContent: { hasMore: true } };

describe("formatMcpFindings", () => {
  test("prints each warning with its rule, pointer, message, fix and source", () => {
    const findings = checkMcpToolResult(paged, { clients: ["codex"] });
    const [finding] = findings;
    expect(formatMcpFindings(findings)).toBe(
      [
        "warn codex/structured-content-replaces-text at /structuredContent",
        `  ${finding!.message}`,
        `  fix: ${finding!.fix}`,
        `  source: ${finding!.source.url}`,
      ].join("\n"),
    );
  });

  test("is empty when nothing reaches the severity, so a test can expect an empty string", () => {
    expect(formatMcpFindings([])).toBe("");
    const clean = {
      content: [{ type: "text", text: '{"hasMore":true}' }],
      structuredContent: { hasMore: true },
    };
    expect(formatMcpFindings(checkMcpToolResult(clean))).toBe("");
  });

  test("leaves out info unless asked, and prints the worst first", () => {
    // Warnings for the missing hints, info for the schema limit Codex drops.
    const list = {
      tools: [
        {
          name: "search",
          inputSchema: { type: "object", properties: { q: { type: "string", maxLength: 3 } } },
        },
      ],
    };
    const diagnostics = checkMcpToolList(list as never);
    const info = diagnostics.filter((d) => d.severity === "info");
    expect(info.length).toBeGreaterThan(0);
    expect(formatMcpFindings(info)).toBe("");
    const all = formatMcpFindings(diagnostics, { severity: "info" });
    expect(all).toContain(`info ${info[0]!.code} search\n`);
    expect(all).toContain(
      `  docs: https://loadsheet.dev/docs/reference/mcp#${info[0]!.code.toLowerCase()}`,
    );
    const severities = all
      .split("\n")
      .filter((line) => /^\S/u.test(line))
      .map((line) => line.split(" ")[0]!);
    const rank = { error: 2, warn: 1, info: 0 } as Record<string, number>;
    expect(severities).toEqual([...severities].sort((a, b) => rank[b]! - rank[a]!));
  });

  test("names the tool and call of an answer, in a report or on its own", () => {
    const session = normalizeSession(mcpSessionFixtures.orders);
    const report = formatMcpFindings(mcpReport(session), { severity: "info" });
    expect(report).not.toContain(MCP_SESSION_SENTINEL);
    expect(report).toContain(
      "warn codex/structured-content-replaces-text search_orders (call 1) at /structuredContent",
    );
    const answer = checkMcpAnswer(session.calls![0]!, { tools: session.tools });
    expect(formatMcpFindings(answer)).toContain(
      "warn codex/structured-content-replaces-text search_orders at /structuredContent",
    );
    expect(formatMcpFindings(answer, { severity: "info" })).toContain(
      "info answer/text-structured-mismatch search_orders",
    );
  });
});
