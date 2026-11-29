import { NO_REPOSITORY } from "@loadsheet/core";
import type {
  Line,
  Scope,
  Sheet,
  Usage,
  UsageSessionCell,
  UsageSkillCell,
} from "@loadsheet/schema";
import { describe, expect, it } from "vite-plus/test";
import { coverage, movePrompt } from "../src/lib/coverage";

const call = (harness: string, project: string, item: string, calls: number): UsageSkillCell => ({
  day: "2026-11-20",
  harness,
  via: "cli",
  project,
  thread: "main",
  item,
  calls,
});
const ran = (harness: string, project: string, sessions: number): UsageSessionCell => ({
  day: "2026-11-20",
  harness,
  via: "cli",
  project,
  thread: "main",
  sessions,
  compacted: 0,
  compactions: 0,
  manualCompactions: 0,
});
const line = (item: string, calls: number, tokens = 100, scope: Scope = "user"): Line => ({
  item,
  ref: { kind: "skill", name: item.slice(6) },
  scope,
  machines: ["m"],
  chars: { listed: 400, body: 0 },
  tokens: { value: tokens, basis: "estimated" },
  exposure: { sessions: 10, share: 1, bare: 0 },
  use: { byModel: calls, byUser: 0 },
});
const sheet = (harness: string, lines: Line[]) =>
  ({ harness, sessions: 10, lines }) as unknown as Sheet;

const usage: Usage = {
  sessions: [
    ran("codex", "o/a", 10),
    ran("codex", "o/b", 5),
    ran("codex", "o/c", 3),
    ran("codex", "~/tmp", 2),
    ran("claude-code", "o/a", 4),
    ran("claude-code", "o/c", 6),
    { ...ran("codex", "o/c", 50), thread: "subagent" },
  ],
  tokens: [],
  skills: [
    call("codex", "o/a", "skill:vue", 7),
    call("codex", "o/b", "skill:vue", 1),
    call("codex", "o/c", "skill:vue", 1),
    call("codex", "o/a", "skill:nuxt", 4),
    call("codex", "o/a", "skill:local", 2),
    call("codex", "~/tmp", "skill:scratch", 1),
    call("claude-code", "o/c", "skill:nuxt", 3),
  ],
};
const sheets = [
  sheet("codex", [
    line("skill:vue", 9, 50),
    line("skill:nuxt", 4, 200),
    line("skill:local", 2, 80, "project"),
    line("skill:scratch", 1, 30),
  ]),
  sheet("claude-code", [line("skill:nuxt", 3, 300)]),
];

describe("coverage", () => {
  it("orders project columns by sessions and keeps no repository last", () => {
    const all = coverage(usage, sheets, null);
    expect(all.projects.map((p) => [p.id, p.sessions])).toEqual([
      ["o/a", 14],
      ["o/c", 9],
      ["o/b", 5],
      [NO_REPOSITORY, 2],
    ]);
    // The columns stay when one harness is on view; only its sessions count.
    expect(coverage(usage, sheets, "claude-code").projects.map((p) => [p.id, p.sessions])).toEqual([
      ["o/a", 4],
      ["o/c", 6],
      ["o/b", 0],
      [NO_REPOSITORY, 0],
    ]);
  });

  it("sorts called skills by spread, then calls", () => {
    const all = coverage(usage, sheets, null);
    expect(all.called.map((s) => [s.s, s.projects.length, s.calls])).toEqual([
      ["skill:vue", 3, 9],
      ["skill:nuxt", 2, 7],
      ["skill:local", 1, 2],
      ["skill:scratch", 1, 1],
    ]);
    expect(all.cell("skill:nuxt", "o/c")).toEqual({ n: 3, by: new Map([["claude-code", 3]]) });
    expect(all.cell("skill:nuxt", "o/b")).toBeUndefined();
  });

  it("saves the global copy's tokens in the main sessions of projects that never call it", () => {
    const all = coverage(usage, sheets, null);
    const nuxt = all.called.find((s) => s.s === "skill:nuxt")!;
    // Codex's o/b and no-repository sessions at 200; with every harness on view, o/a and o/c call it.
    expect(nuxt.global).toEqual(["claude-code", "codex"]);
    expect(nuxt.saves).toBe((5 + 2) * 200);
    expect(nuxt.tokens).toBe(300);
    expect(all.narrow.map((s) => s.s)).toEqual(["skill:nuxt"]);

    // One harness on view counts only its own calls, so codex's call in o/a no longer covers claude-code there.
    const claude = coverage(usage, sheets, "claude-code");
    expect(claude.called.map((s) => [s.s, s.saves])).toEqual([["skill:nuxt", 4 * 300]]);
  });

  it("does not suggest moving project skills, skills called outside a repository, or wide ones", () => {
    const all = coverage(usage, sheets, null);
    const by = new Map(all.called.map((s) => [s.s, s]));
    expect(by.get("skill:local")!.narrow).toBe(false);
    expect(by.get("skill:scratch")!.narrow).toBe(false);
    expect(by.get("skill:vue")!.narrow).toBe(false);
  });

  it("shades cells by the quantiles of every cell's calls", () => {
    const { level } = coverage(usage, sheets, null);
    expect(level(1)).toBe(32);
    expect(level(7)).toBe(100);
  });

  it("is empty without skill calls", () => {
    const none = coverage(undefined, [], null);
    expect([none.projects, none.called, none.narrow]).toEqual([[], [], []]);
  });
});

describe("movePrompt", () => {
  it("names the skill, its projects, the window and the harnesses holding the global copy", () => {
    const nuxt = coverage(usage, sheets, null).called.find((s) => s.s === "skill:nuxt")!;
    expect(movePrompt(nuxt, "in the last 30 days", (h) => h.toUpperCase())).toBe(
      "Move my `nuxt` skill from my global skills into o/a and o/c: in the last 30 days only those " +
        "projects called it. Put it in each project's skills folder for CLAUDE-CODE, CODEX, then remove " +
        "the global copy.",
    );
  });
});
