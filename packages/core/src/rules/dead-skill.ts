import type { Finding } from "@loadsheet/schema";
import { removeFixes, uniqueFixes } from "../fixes.ts";
import { byWaste, defineRule, hitsByItem, sum, tokensOf, type RuleSheet } from "./rule.ts";

/** Whether a session lists the skill: some install lets the model invoke it, or none is known. */
const listedNow = (sheet: RuleSheet, item: string, machine?: string) => {
  const all = sheet.installs(item);
  const installs =
    machine === undefined ? all : all.filter((install) => install.machine === machine);
  return installs.length === 0 || installs.some(({ item: install }) => install.modelInvocable);
};

/**
 * A skill listed in at least minSessions sessions over at least minDays days, and never invoked by
 * the model or the user. One every install already hides from the model is listed no more: its
 * finding would count history, not what a session loads now.
 */
export const deadSkill = defineRule({
  id: "dead-skill",
  needs: ["listing", "modelUse", "userUse"],
  enough: (sheet, options) => sheet.days >= options.minDays,
  run: ({ sheets, options, unfiltered }) => {
    const hits = hitsByItem(
      sheets,
      (line, sheet) =>
        line.ref.kind === "skill" &&
        line.exposure.sessions >= options.minSessions &&
        line.use.byModel + line.use.byUser === 0 &&
        listedNow(sheet, line.item),
    );
    const findings: Finding[] = [];
    for (const [item, group] of hits) {
      findings.push({
        id: `dead-skill:${item}`,
        rule: "dead-skill",
        level: "cut",
        item,
        where: group.flatMap(({ sheet, line }) =>
          line.machines
            .filter((machine) => listedNow(sheet, item, machine))
            .map((machine) => ({ machine, harness: sheet.harness })),
        ),
        evidence: {
          sessions: sum(group, ({ line }) => line.exposure.sessions),
          days: Math.min(...group.map(({ sheet }) => sheet.days)),
          byModel: 0,
          byUser: 0,
        },
        savesTokens: tokensOf(group),
        fixes: uniqueFixes(
          group.flatMap(({ sheet, line }) => removeFixes(sheet, line, unfiltered, "listed")),
        ),
      });
    }
    return findings.sort(byWaste);
  },
});
