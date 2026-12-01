import type { Finding, Id } from "@loadsheet/schema";
import { installsOf } from "../fixes.ts";
import { defineRule, type RuleSheet } from "./rule.ts";

interface Heavy {
  sheet: RuleSheet;
  machines: string[];
  chars: number;
}

const effectiveInstalls = (sheet: RuleSheet, line: RuleSheet["lines"][number]) => {
  const machines = new Map<string, ReturnType<typeof installsOf>>();
  for (const install of installsOf(sheet, line)) {
    const copies = machines.get(install.machine) ?? [];
    copies.push(install);
    machines.set(install.machine, copies);
  }
  return [...machines.values()].flatMap((copies) => {
    if (sheet.harness === "claude-code") {
      const paths = new Set(copies.map(({ item }) => item.path));
      copies = copies.filter(({ item }) => {
        const command = /^(.*\/)?commands\/(.+)\.md$/u.exec(item.path);
        if (!command) return true;
        const skill = `${command[1] ?? ""}skills/${command[2]!.replaceAll("/", ":")}`;
        return !paths.has(skill) && !paths.has(`${skill}/SKILL.md`);
      });
    }
    return copies.length === 1 ? copies : [];
  });
};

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
        const installs = effectiveInstalls(sheet, line)
          .filter(({ item }) => item.chars.body > options.maxChars)
          .filter(({ machine }) => sheet.loadsOn(machine, line.item) > 0);
        if (!installs.length) continue;
        const chars = Math.max(...installs.map(({ item }) => item.chars.body));
        const machines = [...new Set(installs.map(({ machine }) => machine))];
        hits.set(line.item, [...(hits.get(line.item) ?? []), { sheet, machines, chars }]);
      }
    }
    const findings: Finding[] = [];
    for (const [item, group] of hits) {
      const loads = group.reduce(
        (total, { sheet, machines }) =>
          machines.reduce((sum, machine) => sum + sheet.loadsOn(machine, item), total),
        0,
      );
      if (loads < Math.max(1, options.minLoads)) continue;
      findings.push({
        id: `heavy-skill:${item}`,
        rule: "heavy-skill",
        level: "info",
        item,
        where:
          mode === "pack"
            ? []
            : group.flatMap(({ machines, sheet }) =>
                machines.map((machine) => ({ machine, harness: sheet.harness })),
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
