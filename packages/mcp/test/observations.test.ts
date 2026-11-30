import { describe, expect, test } from "vite-plus/test";
import { mcpFixtures } from "../src/fixtures.ts";
import {
  checkMcpClientLimits,
  checkMcpToolResult,
  MCP_CLIENT_VARIANTS,
  mcpClientRules,
  mcpObservations,
  type McpClient,
  type McpToolResult,
} from "../src/index.ts";
import { observationCounts } from "../src/observations.ts";

const ruleOf = (id: string) => mcpClientRules.find((rule) => rule.rule === id);
const variantsOf = (client: McpClient): readonly string[] =>
  (MCP_CLIENT_VARIANTS as Partial<Record<McpClient, readonly string[]>>)[client] ?? [];

describe("observations", () => {
  test("every observation names an existing rule", () => {
    for (const observation of mcpObservations)
      expect(ruleOf(observation.rule), observation.rule).toBeDefined();
  });

  test("no rule and variant is observed twice", () => {
    const keys = mcpObservations.map(({ rule, variant }) => `${rule} ${variant ?? "-"}`);
    expect(new Set(keys).size).toBe(keys.length);
  });

  test("variants belong to the rule's client", () => {
    for (const rule of mcpClientRules)
      if (rule.variant) expect(variantsOf(rule.client), rule.rule).toContain(rule.variant);
    for (const observation of mcpObservations) {
      if (!observation.variant) continue;
      const client = ruleOf(observation.rule)!.client;
      expect(variantsOf(client), observation.rule).toContain(observation.variant);
    }
  });

  test("dates are ISO days and notes are one plain sentence", () => {
    for (const observation of mcpObservations) {
      expect(new Date(observation.date).toISOString().slice(0, 10)).toBe(observation.date);
      expect(observation.note, observation.rule).toMatch(/^[^\n]+\.$/);
      expect(observation.note, observation.rule).not.toContain("—");
      expect(observation.evidence.trim(), observation.rule).not.toBe("");
    }
  });

  test("no error rule has a test that didn't reproduce it", () => {
    for (const rule of mcpClientRules.filter((candidate) => candidate.severity === "error"))
      for (const observation of mcpObservations)
        if (observationCounts(rule, observation))
          expect(observation.outcome, `${rule.rule} ${observation.variant ?? ""}`).toBe(
            "confirmed",
          );
  });
});

describe("finding evidence", () => {
  const fail = (rule: string) => mcpFixtures[rule]!.fail;

  test("a rule a client was seen applying is observed", () => {
    const [finding] = checkMcpClientLimits([fail("claude-code/tool-name-length")], {
      clients: ["claude-code"],
    }).filter((candidate) => candidate.rule === "claude-code/tool-name-length");
    expect(finding).toMatchObject({
      evidence: "observed",
      observed: { version: "2.1.332", date: "2026-11-30" },
    });
    expect(finding).not.toHaveProperty("variant");
    expect(finding?.observed).not.toHaveProperty("variant");
  });

  test("a documented finding keeps the rule's variant in JSON", () => {
    const findings = checkMcpClientLimits([fail("copilot-studio/reference")], {
      clients: ["copilot-studio"],
      copilotStudioStandard: true,
    }).filter((finding) => finding.rule === "copilot-studio/reference");
    const [reference] = JSON.parse(JSON.stringify(findings));
    expect(reference).toMatchObject({
      variant: "standard-harness",
      severity: "error",
      evidence: "documented",
    });
    expect(reference).not.toHaveProperty("observed");
  });

  test("only a confirmed test on the rule's variant counts", () => {
    const [codex] = checkMcpToolResult(fail("codex/structured-content-replaces-text"), {
      clients: ["codex"],
    });
    expect(codex).toMatchObject({
      rule: "codex/structured-content-replaces-text",
      variant: "direct-calls",
      evidence: "observed",
      observed: { variant: "direct-calls" },
    });
    // Copilot Studio's rule holds on the standard harness; its only test ran on the Copilot harness.
    const [copilot] = checkMcpClientLimits([fail("copilot-studio/numeric-exclusive-minimum")], {
      clients: ["copilot-studio"],
    }).filter((finding) => finding.rule === "copilot-studio/numeric-exclusive-minimum");
    expect(copilot?.evidence).toBe("documented");
  });

  test("a test that didn't reproduce the rule leaves it documented", () => {
    const result = fail("claude-code/result-token-warning") as McpToolResult;
    const [finding] = checkMcpToolResult(result, { clients: ["claude-code"] }).filter(
      (candidate) => candidate.rule === "claude-code/result-token-warning",
    );
    expect(finding?.evidence).toBe("documented");
  });
});
