import type { Finding, Fix, Where } from "@loadsheet/schema";
import { subagentModelFix } from "../fixes.ts";
import { defineRule } from "./rule.ts";

interface Group {
  type: string;
  model: string;
  requests: number;
  context: number;
  where: Where[];
}

/**
 * A subagent type whose requests on one model sent over maxContext input and cache tokens on
 * average, over at least minRequests requests in the window: every request pays for that context
 * again, so a large one on a large model costs the most. Where the type has an agent file the
 * user wrote, the fix moves it to a smaller model; a built-in type, such as general-purpose, or
 * one a plugin installs, has no file to change, so the finding only informs.
 */
export const oversizedSubagent = defineRule({
  id: "oversized-subagent",
  needs: ["usage"],
  run: ({ sheets, options, config }) => {
    // Usage is no line of the sheet, so the engine's ignore filter does not reach it.
    const ignored = new Set(config.ignore);
    const groups = new Map<string, Group>();
    const sheetOf = new Map(sheets.map((sheet) => [sheet.harness, sheet]));
    for (const sheet of sheets) {
      for (const machine of sheet.machines) {
        for (const cell of sheet.usageOn(machine)?.subagents ?? []) {
          if (ignored.has(`subagent:${cell.type}`)) continue;
          const key = `${cell.type}\u0000${cell.model}`;
          let group = groups.get(key);
          if (!group) {
            group = { type: cell.type, model: cell.model, requests: 0, context: 0, where: [] };
            groups.set(key, group);
          }
          group.requests += cell.requests;
          group.context += cell.context;
          if (!group.where.some((at) => at.machine === machine && at.harness === sheet.harness))
            group.where.push({ machine, harness: sheet.harness });
        }
      }
    }
    const findings: Finding[] = [];
    for (const group of groups.values()) {
      if (group.requests < Math.max(1, options.minRequests)) continue;
      const context = Math.round(group.context / group.requests);
      if (context <= options.maxContext) continue;
      const fixes: Fix[] = group.where.flatMap(({ machine, harness }) => {
        const sheet = sheetOf.get(harness)!;
        return subagentModelFix(sheet, machine, group.type, group.model) ?? [];
      });
      findings.push({
        // One finding per type and model; the id names the model, the item the type.
        id: `oversized-subagent:subagent:${group.type}@${group.model}`,
        rule: "oversized-subagent",
        level: fixes.length ? "fix" : "info",
        item: `subagent:${group.type}`,
        where: group.where,
        evidence: {
          context,
          requests: group.requests,
          maxContext: options.maxContext,
          minRequests: options.minRequests,
        },
        fixes,
      });
    }
    // The most context sent first: mean context times requests.
    const sent = (finding: Finding) => finding.evidence.context! * finding.evidence.requests!;
    return findings.sort((a, b) => sent(b) - sent(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  },
});
