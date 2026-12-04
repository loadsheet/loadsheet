import { NO_REPOSITORY } from "@loadsheet/core";
import type { Coverage as Reading, ResolvedConfig, Sheet, Usage } from "@loadsheet/schema";
import { costOn, itemName, projectOf } from "./report";
import { skillLinks } from "./sunburst";

/** A project column of the grid: its sessions in the harnesses on view, and the skill calls made in it. */
interface CoverageProject {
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
  /**
    Harnesses whose global copy a move takes away: those on view that install it in the user's skills, and any other
    reading the same folder. Codex's bundled `.system` skills are never among them.
  */
  global: string[];
  /** Where those harnesses called it, most first: the projects a move puts it in. */
  reach: [string, number][];
  /** Tokens its global copies cost over the window in the sessions of projects that never call it. */
  saves: number;
  /**
    Called in only one or two repositories by every harness holding a global copy, each of which records skill calls:
    worth moving into them. A harness that records sessions but not calls could need it anywhere, and so could one
    with sessions of any thread a store filled in, in another project, or calls a filtered report left out.
  */
  narrow: boolean;
}

interface CoverageCell {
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
const NARROW = 2;
export const LEVELS = [32, 50, 72, 100] as const;

const key = (a: string, b: string) => `${a}\u0000${b}`;
const add = <K>(m: Map<K, number>, k: K, n: number) => m.set(k, (m.get(k) ?? 0) + n);

/** A skill Codex ships in its own `.system` folder: listed as the user's, but not theirs to move. */
const bundled = (path: string | undefined) => !!path && /(^|\/)\.system\//.test(path);

/**
  The report options that leave sessions or skill calls out of the report, when set: a project outside the calls on
  view may still call a skill, so the report is partial and suggests no move. The window isn't among them, since a
  move names its days, and neither is `ignore`, which only hides findings.
*/
export const partialBy = (config: ResolvedConfig): string[] =>
  [
    config.harnesses?.length && "harnesses",
    config.via.include.length && "via.include",
    config.via.exclude.length && "via.exclude",
  ].filter((f): f is string => !!f);

/**
  Harnesses whose sessions record skill calls on every machine read, so a skill they never called in a project is
  unused there; and for each, the days a store without skill calls filled in, which say nothing either way.
*/
function telemetry(readings: readonly Reading[]) {
  const observed = new Map<string, boolean>();
  const blind = new Map<string, [string, string][]>();
  for (const r of readings) {
    observed.set(r.harness, (observed.get(r.harness) ?? true) && r.signals.modelUse !== "none");
    for (const b of r.backfill ?? [])
      blind.set(r.harness, [...(blind.get(r.harness) ?? []), [b.firstDay, b.lastDay]]);
  }
  return {
    observed: (h: string) => observed.get(h) === true,
    seen: (h: string, day: string) => !blind.get(h)?.some(([a, b]) => day >= a && day <= b),
  };
}

/**
  Skill calls by project for one harness, or every harness when `harness` is null. The columns are every project
  with a skill call in any harness, ordered by every harness's sessions and calls, so they stay put when the harness
  changes. `readings` are the report's coverage rows: what each harness could tell on each machine. `partial` is set
  when the report left sessions or calls out (see `partialBy`), and then no move is offered.
*/
export function coverage(
  usage: Usage | undefined,
  sheets: readonly Sheet[],
  harness: string | null,
  readings: readonly Reading[] = [],
  partial = false,
): Coverage {
  const links = skillLinks(usage);
  const { observed, seen } = telemetry(readings);
  const shown = links.filter((l) => !harness || l.h === harness);
  const onView = (h: string) => !harness || h === harness;

  const projectSessions = new Map<string, number>();
  const everySession = new Map<string, number>();
  /** Main sessions by harness, then project, that could have recorded a skill call: what a move's savings count. */
  const sessions = new Map<string, Map<string, number>>();
  /** Projects by harness with sessions of any thread a store filled in, whose skill calls are unknown. */
  const unknown = new Map<string, Set<string>>();
  for (const c of usage?.sessions ?? []) {
    if (!c.sessions) continue;
    const p = projectOf(c.project);
    if (!seen(c.harness, c.day))
      unknown.set(c.harness, (unknown.get(c.harness) ?? new Set()).add(p));
    if (c.thread !== "main") continue;
    add(everySession, p, c.sessions);
    if (onView(c.harness)) add(projectSessions, p, c.sessions);
    if (!seen(c.harness, c.day)) continue;
    let byProject = sessions.get(c.harness);
    if (!byProject) sessions.set(c.harness, (byProject = new Map()));
    add(byProject, p, c.sessions);
  }
  const everyCall = new Map<string, number>();
  for (const l of links) add(everyCall, l.p, l.n);

  const cells = new Map<string, CoverageCell>();
  const bySkill = new Map<string, Map<string, number>>();
  const projectCalls = new Map<string, number>();
  /** How many skills were called in each project: one per cell. */
  const projectSkills = new Map<string, number>();
  for (const l of shown) {
    const k = key(l.s, l.p);
    let c = cells.get(k);
    if (!c) {
      cells.set(k, (c = { n: 0, by: new Map() }));
      add(projectSkills, l.p, 1);
    }
    c.n += l.n;
    add(c.by, l.h, l.n);
    add(projectCalls, l.p, l.n);
    const m = bySkill.get(l.s) ?? new Map<string, number>();
    add(m, l.p, l.n);
    bySkill.set(l.s, m);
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
        (everyCall.get(b.id) ?? 0) - (everyCall.get(a.id) ?? 0) ||
        (a.id < b.id ? -1 : 1),
    );

  // What each skill costs a session in each harness, and where its copy lives.
  type Install = { h: string; tokens: number; global: boolean; path?: string };
  const installs = new Map<string, Install[]>();
  for (const sheet of sheets) {
    const cost = costOn(sheet);
    for (const l of sheet.lines) {
      if (l.ref.kind !== "skill" || !l.scope) continue;
      const list = installs.get(l.item) ?? [];
      const global = l.scope === "user" && !bundled(l.path);
      list.push({ h: sheet.harness, tokens: cost(l), global, path: l.path });
      installs.set(l.item, list);
    }
  }
  const byOrder = (a: [string, number], b: [string, number]) =>
    b[1] - a[1] || (a[0] < b[0] ? -1 : 1);

  const called = [...bySkill].map(([s, by]): CoverageSkill => {
    const every = installs.get(s) ?? [];
    const at = every.filter((i) => onView(i.h));
    const copies = at.filter((i) => i.global);
    const folders = new Set(copies.map((i) => i.path).filter(Boolean));
    const global = [
      ...new Set(
        every.filter((i) => i.global && (onView(i.h) || folders.has(i.path))).map((i) => i.h),
      ),
    ].sort();
    const reach = new Map<string, number>();
    for (const l of links) if (l.s === s && global.includes(l.h)) add(reach, l.p, l.n);
    let saves = 0;
    for (const h of global) {
      const tok = Math.max(...every.filter((i) => i.global && i.h === h).map((i) => i.tokens));
      for (const [p, n] of sessions.get(h) ?? []) if (!reach.has(p)) saves += n * tok;
    }
    saves = Math.round(saves);
    return {
      s,
      calls: [...by.values()].reduce((a, b) => a + b, 0),
      projects: [...by].sort(byOrder),
      tokens: at.length ? Math.max(...at.map((i) => i.tokens)) : undefined,
      global,
      reach: [...reach].sort(byOrder),
      saves,
      narrow:
        !partial &&
        copies.length > 0 &&
        global.every(
          (h) => observed(h) && [...(unknown.get(h) ?? [])].every((p) => reach.has(p)),
        ) &&
        reach.size > 0 &&
        reach.size <= NARROW &&
        !reach.has(NO_REPOSITORY) &&
        saves > 0,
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
  const ps = skill.reach.map(([p]) => p);
  return (
    `Move my \`${itemName(skill.s)}\` skill from my global skills into ${ps.join(" and ")}: ` +
    `${span} only ${ps.length === 1 ? "that project" : "those projects"} called it. ` +
    `Put it in each project's skills folder for ${skill.global.map(harnessName).join(", ")}, ` +
    `then remove the global copy.`
  );
}
