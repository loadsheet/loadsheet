import { joinRuns, type Scan } from "@loadsheet/schema";
import { describe, expect, it } from "vite-plus/test";
import { foldFacts, type Fact } from "../src/index.ts";
import { joinSpend } from "../src/sum.ts";
import { recentActivity } from "../src/node/index.ts";

const T = Date.parse("2026-11-22T10:00:00Z") / 1000;

describe("joinRuns", () => {
  it("joins runs at most 300 seconds apart, in any order, and sums their requests", () => {
    expect(joinRuns([T + 600, T + 650, 1], [T, T + 10, 2], [T + 311, T + 400, 3])).toEqual([
      T,
      T + 10,
      2,
      T + 311,
      T + 650,
      4,
    ]);
    expect(joinRuns([T, T + 100, 1], [T + 20, T + 50, 1])).toEqual([T, T + 100, 2]);
    expect(joinRuns()).toEqual([]);
  });
});

describe("activity facts", () => {
  it("makes runs of a thread's requests by lane, and a subagent's type", () => {
    const tokens = (at: number, agent?: string): Fact => ({
      type: "usage-tokens",
      day: "2026-11-22",
      via: "cli",
      project: "acme/app",
      thread: agent ? "subagent" : "main",
      model: "claude-opus-5-5",
      input: 1,
      output: 1,
      reasoning: 0,
      cacheRead: 0,
      cacheWrite: 0,
      cacheWrite5m: 0,
      cacheWrite1h: 0,
      cacheRewrite: 0,
      threadId: "a",
      ...(agent ? { agent } : {}),
      at,
    });
    const usage = foldFacts("claude-code", [
      tokens(T),
      tokens(T + 200),
      tokens(T + 1000),
      tokens(T + 50, "x"),
      { type: "usage-agent", threadId: "a", agent: "x", agentType: "Explore" },
    ]).usage!;
    expect(usage.activity).toEqual([
      {
        harness: "claude-code",
        id: "a",
        via: "cli",
        project: "acme/app",
        model: "claude-opus-5-5",
        runs: [T, T + 200, 2, T + 1000, T + 1000, 1],
      },
      {
        harness: "claude-code",
        id: "a",
        via: "cli",
        agent: "x",
        project: "acme/app",
        model: "claude-opus-5-5",
        runs: [T + 50, T + 50, 1],
      },
    ]);
    expect(usage.agents).toEqual([
      { harness: "claude-code", id: "a", agent: "x", type: "Explore" },
    ]);
  });
});

describe("recentActivity", () => {
  it("keeps the runs that end in the last 3 days, and the types of the lanes left", () => {
    const now = new Date((T + 3 * 86_400 + 100) * 1000);
    const scan = {
      usage: {
        sessions: [],
        tokens: [],
        activity: [
          {
            harness: "codex",
            id: "a",
            via: "cli",
            project: "p",
            model: "m",
            runs: [T, T + 50, 1, T + 200, T + 400, 2],
          },
          {
            harness: "codex",
            id: "a",
            via: "cli",
            agent: "x",
            project: "p",
            model: "m",
            runs: [T, T + 10, 1],
          },
        ],
        agents: [{ harness: "codex", id: "a", agent: "x", type: "explorer" }],
      },
    } as unknown as Scan;
    expect(recentActivity(scan, now).usage).toEqual({
      sessions: [],
      tokens: [],
      activity: [
        {
          harness: "codex",
          id: "a",
          via: "cli",
          project: "p",
          model: "m",
          runs: [T + 200, T + 400, 2],
        },
      ],
    });
  });
});

describe("joinSpend", () => {
  const midnight = Date.parse("2026-11-23T00:00:00Z") / 1000;
  it("joins one turn's runs at most 300 seconds apart, never across a prompt or midnight", () => {
    expect(
      joinSpend(
        [T, T + 10, 1, 100, 80, T - 5],
        [T + 200, T + 210, 1, 50, 40, T - 5],
        // Same gap, a new prompt: a new run.
        [T + 400, T + 400, 1, 10, 8, T + 390],
        [midnight - 60, midnight - 60, 1, 7, 5, T + 390],
        // Two minutes later, the next UTC day: a new run.
        [midnight + 60, midnight + 60, 1, 3, 2, T + 390],
      ),
    ).toEqual(
      [
        [T, T + 210, 2, 150, 120, T - 5],
        [T + 400, T + 400, 1, 10, 8, T + 390],
        [midnight - 60, midnight - 60, 1, 7, 5, T + 390],
        [midnight + 60, midnight + 60, 1, 3, 2, T + 390],
      ].flat(),
    );
  });
});
