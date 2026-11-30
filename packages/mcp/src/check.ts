import { mcpClientRules } from "./clients/index.ts";
import { normalizeToolList } from "./input.ts";
import { observedBy } from "./observations.ts";
import type { McpClient, McpClientRule, McpFinding, McpListContext, McpRuleHits } from "./types.ts";

export interface CheckMcpClientLimitsOptions {
  /** Clients to check against. Defaults to every client. */
  clients?: readonly McpClient[];
  /** Treat standard-harness findings as applicable to the selected Copilot Studio target. */
  copilotStudioStandard?: boolean;
  /**
   * The name the user gives the server in the client's config, which clients prefix to tool
   * names. Not `serverInfo.name`. Without it, name-length checks assume a one-character name.
   */
  serverName?: string;
}

/**
 * Checks a server's `tools/list` result against each client's documented or source-confirmed
 * limits, one finding per client and location. `checkMcpToolList` groups these into coded
 * findings. Accepts a tools array, `{ tools }`, `{ initialize, tools }`, or a JSON-RPC response.
 */
export function checkMcpClientLimits(
  input: unknown,
  options: CheckMcpClientLimitsOptions = {},
): McpFinding[] {
  const list = normalizeToolList(input);
  const context: McpListContext = { serverName: options.serverName, initialize: list.initialize };
  const findings: McpFinding[] = [];
  for (const rule of rulesFor(options.clients)) {
    if (rule.scope === "server") findings.push(...toFindings(rule, rule.check(list, context)));
    else if (rule.scope === "tool")
      for (const tool of list.tools)
        findings.push(
          ...toFindings(rule, rule.check(tool, context), tool.name, options.copilotStudioStandard),
        );
  }
  return findings;
}

const CLIENTS = new Set(mcpClientRules.map((rule) => rule.client));

export function rulesFor(clients: readonly McpClient[] | undefined): readonly McpClientRule[] {
  if (!clients) return mcpClientRules;
  const unknown = clients.filter((client) => !CLIENTS.has(client));
  if (unknown.length)
    throw new TypeError(
      `Unknown MCP client ${unknown.map((client) => JSON.stringify(client)).join(", ")}; expected one of ${[...CLIENTS].join(", ")}.`,
    );
  return mcpClientRules.filter((rule) => clients.includes(rule.client));
}

export function toFindings(
  rule: McpClientRule,
  hits: McpRuleHits,
  tool?: string,
  copilotStudioStandard = false,
): McpFinding[] {
  if (!hits) return [];
  const observation = observedBy(rule);
  const observed = observation && {
    version: observation.version,
    date: observation.date,
    ...(observation.variant ? { variant: observation.variant } : {}),
  };
  return (Array.isArray(hits) ? hits : [hits]).map((hit) => ({
    client: rule.client,
    rule: rule.rule,
    ...(rule.variant ? { variant: rule.variant } : {}),
    effect: rule.effect,
    severity:
      rule.variant === "standard-harness" && !copilotStudioStandard && rule.severity === "error"
        ? "warn"
        : rule.severity,
    ...(rule.variant === "standard-harness" ? { standardHarnessSeverity: rule.severity } : {}),
    confidence: hit.confidence ?? rule.confidence,
    ...(tool === undefined ? {} : { tool }),
    ...(hit.pointer ? { pointer: hit.pointer } : {}),
    ...(hit.affectedPointers ? { affectedPointers: hit.affectedPointers } : {}),
    message: hit.message,
    fix: hit.fix,
    source: rule.source,
    ...(hit.measured ? { measured: hit.measured } : {}),
    evidence: observed ? "observed" : "documented",
    ...(observed ? { observed } : {}),
  }));
}
