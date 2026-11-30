import type { Finding, Id } from "@loadsheet/schema";
import { installsOf } from "../fixes.ts";
import { defineRule, type Hit, type Install } from "./rule.ts";

interface Heavy extends Hit {
  /** The installs over maxChars; none for a line installed nowhere loadsheet reads. */
  installs: Install[];
  chars: number;
}

/**
 * A skill whose body is over maxChars characters and was loaded at least minLoads times in the
 * window: every load puts the whole body in context, so a long body loaded often costs more than
 * its listing ever does. What to cut from the body is the user's call, so no fix.
 */
export const heavySkill = defineRule({
  id: "heavy-skill",
  needs: ["modelUse"],
  run: ({ mode, sheets, options }) => {
    const hits = new Map<Id, Heavy[]>();
    for (const sheet of sheets) {
      for (const line of sheet.lines) {
        if (line.ref.kind !== "skill") continue;
        const all = installsOf(sheet, line);
        const installs = all.filter(({ item }) => item.chars.body > options.maxChars);
        const chars = all.length
          ? Math.max(0, ...installs.map(({ item }) => item.chars.body))
          : line.chars.body;
        if (chars <= options.maxChars) continue;
        hits.set(line.item, [...(hits.get(line.item) ?? []), { sheet, line, installs, chars }]);
      }
    }
    const findings: Finding[] = [];
    for (const [item, group] of hits) {
      const loads = group.reduce(
        (total, { line }) => total + line.use.byModel + line.use.byUser,
        0,
      );
      if (loads < Math.max(1, options.minLoads)) continue;
      const machinesOf = ({ line, installs }: Heavy) =>
        installs.length ? [...new Set(installs.map(({ machine }) => machine))] : line.machines;
      findings.push({
        id: `heavy-skill:${item}`,
        rule: "heavy-skill",
        level: "info",
        item,
        where:
          mode === "pack"
            ? []
            : group.flatMap((hit) =>
                machinesOf(hit).map((machine) => ({ machine, harness: hit.sheet.harness })),
              ),
        evidence: {
          chars: Math.max(...group.map((hit) => hit.chars)),
          loads,
          maxChars: options.maxChars,
          minLoads: options.minLoads,
        },
        fixes: [],
      });
    }
    // Most characters loaded first: what trimming the body would save over the window.
    const loaded = (finding: Finding) => finding.evidence.chars! * finding.evidence.loads!;
    return findings.sort(
      (a, b) => loaded(b) - loaded(a) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    );
  },
});
