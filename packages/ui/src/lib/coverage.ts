import { NO_REPOSITORY } from "@loadsheet/core";
import type { Sheet, Usage } from "@loadsheet/schema";
import { costOn, itemName } from "./report";
import { projectOf, skillLinks } from "./sunburst";

/** A project column of the grid: its sessions in the harnesses on view, and the skill calls made in it. */
export interface CoverageProject {
  id: string;
  sessions: number;
  calls: number;
  /** How many skills were called in it. */
  skills: number;
}

/** A called skill: its calls by project, what it costs a session, and what moving it into those projects saves. */
export interface CoverageSkill {
  s: string;
  calls: number;
  /** Calls by project, most first. */
  projects: [string, number][];
  /** Tokens it adds to a session, the most of the harnesses on view that install it; absent when none does. */
  tokens?: number;
  /** Harnesses on view that install it in the user's global skills, the copy a move takes away. */
  global: string[];
  /** Tokens its global copies cost over the window in the sessions of projects that never call it. */
  saves: number;
  /** Called only in one or two repositories and installed globally: worth moving into them. */
  narrow: boolean;
}

export interface CoverageCell {
  n: number;
  by: Map<string, number>;
}

export interface Coverage {
  projects: CoverageProject[];
  /** Called skills, the widest spread first. */
  called: CoverageSkill[];
  /** The narrow ones, most saved first. */
  narrow: CoverageSkill[];
  cell: (s: string, p: string) => CoverageCell | undefined;
  /** A cell's shade, 32 to 100 (a percentage of its colour), from the quantiles of every cell's calls. */
  level: (n: number) => number;
}

/** Projects calling a skill at most this many times count as narrow. */
export const NARROW = 2;
export const LEVELS = [32, 50, 72, 100] as const;

const key = (a: string, b: string) => `${a}\u0000${b}`;
const add = <K>(m: Map<K, number>, k: K, n: number) => m.set(k, (m.get(k) ?? 0) + n);

/**
  Skill calls by project for one harness, or every harness when `harness` is null. The columns are every project
  with a skill call in any harness, ordered by every harness's sessions, so they stay put when the harness changes.
*/
export function coverage(
  usage: Usage | undefined,
  sheets: readonly Sheet[],
  harness: string | null,
): Coverage {
  const links = skillLinks(usage);
  const shown = links.filter((l) => !harness || l.h === harness);
  const onView = (h: string) => !harness || h === harness;

  const sessions = new Map<string, number>();
  for (const c of usage?.sessions ?? [])
    if (c.thread === "main" && c.sessions)
      add(sessions, key(c.harness, projectOf(c.project)), c.sessions);
  const projectSessions = new Map<string, number>();
  const everySession = new Map<string, number>();
  for (const [k, n] of sessions) {
    const [h, p] = k.split("\u0000") as [string, string];
    add(everySession, p, n);
    if (onView(h)) add(projectSessions, p, n);
  }

  const cells = new Map<string, CoverageCell>();
  const bySkill = new Map<string, Map<string, number>>();
  for (const l of shown) {
    const k = key(l.s, l.p);
    const c = cells.get(k) ?? { n: 0, by: new Map() };
    c.n += l.n;
    add(c.by, l.h, l.n);
    cells.set(k, c);
    const m = bySkill.get(l.s) ?? new Map<string, number>();
    add(m, l.p, l.n);
    bySkill.set(l.s, m);
  }

  const projectCalls = new Map<string, number>();
  const projectSkills = new Map<string, number>();
  for (const [k, c] of cells) {
    const p = k.split("\u0000")[1]!;
    add(projectCalls, p, c.n);
    add(projectSkills, p, 1);
  }
  const projects = [...new Set(links.map((l) => l.p))]
    .map((id) => ({
      id,
      sessions: projectSessions.get(id) ?? 0,
      calls: projectCalls.get(id) ?? 0,
      skills: projectSkills.get(id) ?? 0,
    }))
    .sort(
      (a, b) =>
        +(a.id === NO_REPOSITORY) - +(b.id === NO_REPOSITORY) ||
        (everySession.get(b.id) ?? 0) - (everySession.get(a.id) ?? 0) ||
        b.calls - a.calls ||
        (a.id < b.id ? -1 : 1),
    );

  // What each skill costs a session in each harness on view, and where its copy lives.
  const installs = new Map<string, { h: string; tokens: number; global: boolean }[]>();
  for (const sheet of sheets) {
    if (!onView(sheet.harness)) continue;
    const cost = costOn(sheet);
    for (const l of sheet.lines) {
      if (l.ref.kind !== "skill" || !l.scope) continue;
      const list = installs.get(l.item) ?? [];
      list.push({ h: sheet.harness, tokens: cost(l), global: l.scope === "user" });
      installs.set(l.item, list);
    }
  }

  const called = [...bySkill].map(([s, by]): CoverageSkill => {
    const at = installs.get(s) ?? [];
    const global = [...new Set(at.filter((i) => i.global).map((i) => i.h))].sort();
    let saves = 0;
    for (const h of global) {
      const tok = Math.max(...at.filter((i) => i.global && i.h === h).map((i) => i.tokens));
      for (const [k, n] of sessions) {
        const [hh, p] = k.split("\u0000") as [string, string];
        if (hh === h && !by.has(p)) saves += n * tok;
      }
    }
    saves = Math.round(saves);
    return {
      s,
      calls: [...by.values()].reduce((a, b) => a + b, 0),
      projects: [...by].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)),
      tokens: at.length ? Math.max(...at.map((i) => i.tokens)) : undefined,
      global,
      saves,
      narrow: by.size <= NARROW && !by.has(NO_REPOSITORY) && global.length > 0 && saves > 0,
    };
  });
  called.sort(
    (a, b) => b.projects.length - a.projects.length || b.calls - a.calls || (a.s < b.s ? -1 : 1),
  );
  const narrow = called
    .filter((c) => c.narrow)
    .sort((a, b) => b.saves - a.saves || (a.s < b.s ? -1 : 1));

  const values = [...cells.values()].map((c) => c.n).sort((a, b) => a - b);
  const q = (f: number) => values[Math.floor(f * (values.length - 1))] ?? 1;
  const cuts = [q(0.4), q(0.7), q(0.9)] as const;
  const level = (n: number) =>
    n > cuts[2] ? LEVELS[3] : n > cuts[1] ? LEVELS[2] : n > cuts[0] ? LEVELS[1] : LEVELS[0];

  return { projects, called, narrow, cell: (s, p) => cells.get(key(s, p)), level };
}

/** What to paste into an agent to move a narrow skill into the projects that call it. */
export function movePrompt(
  skill: CoverageSkill,
  span: string,
  harnessName: (h: string) => string,
): string {
  const ps = skill.projects.map(([p]) => p);
  return (
    `Move my \`${itemName(skill.s)}\` skill from my global skills into ${ps.join(" and ")}: ` +
    `${span} only ${ps.length === 1 ? "that project" : "those projects"} called it. ` +
    `Put it in each project's skills folder for ${skill.global.map(harnessName).join(", ")}, ` +
    `then remove the global copy.`
  );
}
