import { describe, expect, test } from "vite-plus/test";
import {
  MCP_FIXTURE_SENTINEL,
  mcpControlFixture,
  mcpFixtures,
  type McpFixtureServer,
} from "../src/fixtures.ts";
import { checkMcpClientLimits, checkMcpToolResult, mcpClientRules } from "../src/index.ts";

const clients = [...new Set(mcpClientRules.map((rule) => rule.client))];
const scopeOf = (rule: string) =>
  mcpClientRules.find((candidate) => candidate.rule === rule)!.scope;

/** Every finding a client reports for a fixture server: its tools/list, then each tool's result. */
function served(server: McpFixtureServer, client: (typeof clients)[number]) {
  const list = checkMcpClientLimits(server, { clients: [client] });
  const results = server.tools.flatMap((tool) =>
    checkMcpToolResult(
      tool.name === server.probe && server.result ? server.result : echo(tool.name),
      {
        clients: [client],
        tool,
      },
    ),
  );
  return [...list, ...results];
}

const echo = (tool: string) => ({
  content: [{ type: "text", text: JSON.stringify({ tool, arguments: { x: 1 } }) }],
});

test("every client rule has a fixture, and every fixture a rule", () => {
  expect(Object.keys(mcpFixtures).sort()).toEqual(mcpClientRules.map((rule) => rule.rule).sort());
});

test("the control server reports nothing for any client", () => {
  for (const client of clients) expect(served(mcpControlFixture, client), client).toEqual([]);
});

describe("each fixture server reports its rule and no other for its client", () => {
  for (const fixture of Object.values(mcpFixtures)) {
    test(fixture.rule, () => {
      const found = served(fixture.server, fixture.client);
      expect(found.length).toBeGreaterThan(0);
      expect([...new Set(found.map((finding) => finding.rule))]).toEqual([fixture.rule]);
      if (scopeOf(fixture.rule) === "tool")
        expect(found.every((finding) => finding.tool === fixture.server.probe)).toBe(true);
    });
  }
});

describe("fixture servers", () => {
  test("serve probe_control first and the probe beside it", () => {
    for (const { server } of Object.values(mcpFixtures)) {
      expect(server.tools[0]).toEqual(mcpControlFixture.tools[0]);
      expect(server.tools.map((tool) => tool.name)).toContain(server.probe);
      expect(server.initialize.serverInfo?.name).toBe("loadsheet-fixture");
    }
  });

  test("result probes end in the sentinel", () => {
    for (const fixture of Object.values(mcpFixtures)) {
      if (scopeOf(fixture.rule) !== "result") continue;
      expect(JSON.stringify(fixture.server.result), fixture.rule).toContain(MCP_FIXTURE_SENTINEL);
    }
  });

  test("probes ask to be called with x=1", () => {
    for (const { server } of Object.values(mcpFixtures)) {
      const probe = server.tools.find((tool) => tool.name === server.probe)!;
      expect(JSON.stringify(probe), server.probe).toContain("x=1");
    }
  });
});
