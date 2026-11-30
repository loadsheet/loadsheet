import { estimateTokens } from "../rules/rule.ts";
import { defineQuery, percentOf, periods, titled, type QueryRow } from "./query.ts";
import type { ItemRow, QueryTables } from "./tables.ts";

/** The installed body of each skill a call names: the calling harness's Item, else any harness's. */
const bodies = (items: readonly ItemRow[]) => {
  const own = new Map<string, number>();
  const any = new Map<string, number>();
  for (const item of items) {
    if (item.kind !== "skill") continue;
    const key = `${item.harness} ${item.id}`;
    if (!own.has(key)) own.set(key, item.bodyChars);
    if (!any.has(item.id)) any.set(item.id, item.bodyChars);
  }
  return (harness: string, id: string) => own.get(`${harness} ${id}`) ?? any.get(id);
};

const weigh = (tables: QueryTables, has: (day: string) => boolean) => {
  const body = bodies(tables.items);
  const skills = new Map<string, { loads: number; body: number | null; chars: number }>();
  let loads = 0;
  let matched = 0;
  for (const row of tables.skillCalls) {
    if (!has(row.day)) continue;
    const chars = body(row.harness, row.item);
    const skill = skills.get(row.item) ?? { loads: 0, body: null, chars: 0 };
    skill.loads += row.calls;
    loads += row.calls;
    if (chars !== undefined) {
      skill.body = Math.max(skill.body ?? 0, chars);
      skill.chars += row.calls * chars;
      matched += row.calls;
    }
    skills.set(row.item, skill);
  }
  const all = [...skills.values()].reduce((sum, skill) => sum + skill.chars, 0);
  const rows: QueryRow[] = [...skills]
    .sort(([a, x], [b, y]) => y.chars - x.chars || y.loads - x.loads || (a < b ? -1 : +(a > b)))
    .map(([item, skill]) => ({
      skill: item.slice("skill:".length),
      loads: skill.loads,
      body: skill.body,
      loaded: skill.body === null ? null : estimateTokens(skill.chars),
      share: skill.body === null ? null : percentOf(skill.chars, all),
    }));
  return { rows, loads, matched };
};

export const skillWeight = defineQuery({
  id: "skill-weight",
  title: "Skill weight",
  why: "Which skills' bodies take the most context once loaded: loads times the installed body, so a long skill loaded often shows above a longer one loaded once.",
  when: "Before trimming a skill, to pick the one whose shorter body saves the most.",
  related: ["first-turn-context", "spend-share"],
  run: (tables, options) => {
    let loads = 0;
    let matched = 0;
    const sections = periods(options.splitAt).map(({ name, has }) => {
      const weighed = weigh(tables, has);
      loads += weighed.loads;
      matched += weighed.matched;
      return {
        title: titled("Skills", name),
        columns: [
          { key: "skill", label: "skill" },
          { key: "loads", label: "loads", format: "count" as const },
          { key: "body", label: "body chars", format: "chars" as const },
          { key: "loaded", label: "loaded", format: "tokens" as const },
          { key: "share", label: "share", format: "percent" as const },
        ],
        rows: weighed.rows,
      };
    });
    return {
      sections,
      coverage: [
        { join: "skill loads matched to an installed skill", matched, total: loads, unit: "loads" },
      ],
      notes: [
        "A load is one invocation, by the model or the user, counted on the day its session started.",
        "loaded: loads × the body installed now, about 4 characters a token; a skill that changed since weighs as it is today.",
      ],
    };
  },
});
