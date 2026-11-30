import type { Item, UsageTokenCell } from "@loadsheet/schema";
import { describe, expect, it } from "vite-plus/test";
import { findQuery, queries, queryTables, renderQuery, type TallyPart } from "../src/index.ts";

const tokens = (
  day: string,
  model: string,
  thread: "main" | "subagent",
  output: number,
): UsageTokenCell => ({
  day,
  harness: "claude-code",
  via: "cli",
  project: "~/work/site",
  thread,
  model,
  requests: 1,
  input: 0,
  output,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  cacheRewrite: 0,
});

const skill = (name: string, body: number): Item => ({
  id: `skill:${name}`,
  ref: { kind: "skill", name },
  harnesses: ["claude-code"],
  scope: "user",
  managedBy: "hand",
  path: `~/.claude/skills/${name}`,
  digest: "0".repeat(64),
  chars: { listed: 100, body },
  modelInvocable: true,
});

const calls = (day: string, thread: "main" | "subagent", item: string, count: number) => ({
  day,
  harness: "claude-code",
  via: "cli",
  project: "~/work/site",
  thread,
  item,
  calls: count,
});

const part: TallyPart = {
  harness: "claude-code",
  items: [skill("brew-notes", 4000)],
  tally: {
    sessions: [
      {
        day: "2026-11-10",
        harness: "claude-code",
        via: "cli",
        sessions: 3,
        fixedTokens: 90_000,
        measured: 2,
      },
      {
        day: "2026-11-21",
        harness: "claude-code",
        via: "cli",
        sessions: 1,
        fixedTokens: 50_000,
        measured: 1,
      },
    ],
    cells: [],
    usage: {
      sessions: [],
      tokens: [
        tokens("2026-11-10", "claude-opus-5-5", "main", 1_000_000),
        tokens("2026-11-21", "claude-opus-5-5", "subagent", 1_000_000),
        tokens("2026-11-21", "claude-haiku-5-5", "subagent", 1_000_000),
        tokens("2026-11-21", "mystery-model", "main", 500),
        tokens("2026-12-02", "claude-opus-5-5", "main", 9_000_000),
      ],
      skills: [
        calls("2026-11-10", "main", "skill:brew-notes", 2),
        calls("2026-11-21", "subagent", "skill:brew-notes", 1),
        // Named by transcript text alone: no Item and no listing vouch for it.
        calls("2026-11-21", "main", "skill:made-up", 5),
        calls("2026-11-21", "main", "skill:listed-only", 1),
      ],
    },
    listedSkills: [{ day: "2026-11-21", item: "skill:listed-only" }],
  },
};

const tables = queryTables([part], { since: "2026-11-09", until: "2026-11-30" });

describe("query tables", () => {
  it("keep the days asked for and the skills an Item or a listing names", () => {
    expect(tables.tokens.map((row) => row.day)).not.toContain("2026-12-02");
    expect(tables.skillCalls.map((row) => row.item)).toEqual([
      "skill:brew-notes",
      "skill:brew-notes",
      "skill:listed-only",
    ]);
    expect(tables.tokens.find((row) => row.model === "mystery-model")?.usd).toBeNull();
  });
});

describe("named queries", () => {
  it("each has why, when and related ids that exist", () => {
    for (const query of queries) {
      expect(query.why).not.toBe("");
      expect(query.when).not.toBe("");
      for (const id of query.related) expect(findQuery(id)).toBeDefined();
    }
  });

  it("spend-share splits models and threads by list price, and says what has no price", () => {
    const answer = findQuery("spend-share")!.run(tables, { splitAt: "2026-11-20" });
    expect(answer.sections.map((section) => section.title)).toEqual([
      "Models, before 2026-11-20",
      "Threads, before 2026-11-20",
      "Models, from 2026-11-20",
      "Threads, from 2026-11-20",
    ]);
    const after = answer.sections[3]!.rows;
    // Opus output at $20/MTok and Haiku at $0.50: the subagents' $20.50, the main thread none priced.
    expect(after.find((row) => row.name === "subagent")).toMatchObject({ usd: 20.5, share: 100 });
    expect(answer.coverage[0]).toMatchObject({ matched: 3_000_000, total: 3_000_500 });
  });

  it("skill-weight multiplies loads by the installed body", () => {
    const answer = findQuery("skill-weight")!.run(tables, {});
    expect(answer.sections[0]!.rows[0]).toMatchObject({
      skill: "brew-notes",
      loads: 3,
      body: 4000,
      loaded: 3000,
    });
    expect(answer.coverage[0]).toMatchObject({ matched: 3, total: 4 });
  });

  it("first-turn-context is a mean over the sessions that reported one", () => {
    const query = findQuery("first-turn-context")!;
    const answer = query.run(tables, {});
    expect(answer.sections[0]!.rows[0]).toMatchObject({ sessions: 4, measured: 3, mean: 46_667 });
    const text = renderQuery(query, answer, {
      tool: "loadsheet 0.0.0",
      range: "2026-11-09 to 2026-11-30",
    });
    expect(text).toContain("mean first turn");
    expect(text).toContain("3 of 4 sessions (75.0%)");
  });
});
