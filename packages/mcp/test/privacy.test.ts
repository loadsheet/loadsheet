import { expect, test } from "vite-plus/test";
import { mcpReport, normalizeSession } from "../src/index.ts";
import { MCP_SESSION_SENTINEL, mcpSessionFixtures } from "../src/session-fixtures.ts";

const carries = (value: unknown) => (JSON.stringify(value) ?? "").includes(MCP_SESSION_SENTINEL);

for (const [name, session] of Object.entries(mcpSessionFixtures)) {
  test(`${name}: no argument, answer, error or structured value reaches the report`, () => {
    const calls = session.calls ?? [];
    expect(calls.length).toBeGreaterThan(0);
    // The fixture puts the sentinel everywhere a value can sit, or the test proves nothing.
    expect(calls.some((call) => carries(call.arguments))).toBe(true);
    expect(calls.some((call) => !call.result.isError && carries(call.result.content))).toBe(true);
    expect(calls.some((call) => call.result.isError && carries(call.result.content))).toBe(true);
    expect(calls.some((call) => carries(call.result.structuredContent))).toBe(true);

    const report = mcpReport(normalizeSession(JSON.parse(JSON.stringify(session))));
    expect(report.answers).toHaveLength(calls.length);
    expect(JSON.stringify(report)).not.toContain(MCP_SESSION_SENTINEL);
    expect(JSON.stringify(mcpReport(session, { clients: ["claude-code", "codex"] }))).not.toContain(
      MCP_SESSION_SENTINEL,
    );
  });
}
