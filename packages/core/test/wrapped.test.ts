import { readFileSync } from "node:fs";
import {
  parseReport,
  type Report,
  type UsageSessionCell,
  type UsageTokenCell,
} from "@loadsheet/schema";
import { describe, expect, it } from "vite-plus/test";
import { fixPrompt, shareableWrapped, wrappedData, wrappedFixes } from "../src/index.ts";

const fleet = parseReport(
  JSON.parse(
    readFileSync(new URL("../../../examples/report.example.json", import.meta.url), "utf8"),
  ),
);

const tokens = (cell: Partial<UsageTokenCell>): UsageTokenCell => ({
  day: "2026-11-20",
  harness: "claude-code",
  via: "cli",
  project: "acme/app",
  thread: "main",
  model: "claude-opus-5-5",
  requests: 1,
  input: 0,
  output: 0,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  cacheRewrite: 0,
  ...cell,
});

const sessions = (cell: Partial<UsageSessionCell>): UsageSessionCell => ({
  day: "2026-11-20",
  harness: "claude-code",
  via: "cli",
  project: "acme/app",
  thread: "main",
  sessions: 1,
  compacted: 0,
  compactions: 0,
  manualCompactions: 0,
  ...cell,
});

// The example Report's sheets and findings, with usage on three harnesses: a priced Claude model,
// a priced GPT model in a folder with no repository, and a model with no price.
const report: Report = {
  ...fleet,
  usage: {
    tokens: [
      tokens({
        requests: 10,
        input: 1000,
        output: 100_000,
        cacheRead: 1_000_000,
        cacheWrite: 200_000,
        cacheWrite5m: 100_000,
        cacheWrite1h: 50_000,
        activeSeconds: 3600,
      }),
      tokens({
        day: "2026-11-21",
        harness: "codex",
        thread: "subagent",
        project: "~/notes",
        model: "gpt-6-sol",
        requests: 2,
        input: 2000,
        activeSeconds: 1800,
      }),
      tokens({ day: "2026-11-21", harness: "grok", model: "grok-9", input: 500 }),
    ],
    sessions: [
      sessions({ sessions: 3, compacted: 1, compactions: 2, manualCompactions: 1 }),
      sessions({ day: "2026-11-21", harness: "codex", thread: "subagent", project: "~/notes" }),
    ],
    hours: [
      // Friday 23:00 UTC is Saturday 00:00 in Madrid, an hour ahead in November.
      {
        day: "2026-11-20",
        hour: 23,
        harness: "claude-code",
        thread: "main",
        requests: 10,
        turns: 2,
      },
      { day: "2026-11-21", hour: 9, harness: "codex", thread: "main", requests: 3, turns: 1 },
    ],
  },
};

const data = wrappedData(report, {
  timeZone: "Europe/Madrid",
  isPublic: (project) => project === "acme/app",
})!;

describe("wrappedData", () => {
  it("sums tokens, sessions and compactions over every cell", () => {
    expect(data.totals).toMatchObject({
      tokens: 1_301_000 + 2000 + 500,
      requests: 13,
      sessions: { main: 3, subagent: 1, all: 4 },
      compactions: 2,
      manualCompactions: 1,
      sessionsCompacted: 1,
    });
    expect(data.window).toMatchObject({
      firstDay: "2026-11-20",
      lastDay: "2026-11-21",
      days: 2,
      activeDays: 2,
      requestedDays: fleet.config.window,
    });
  });

  it("prices each model at list prices and leaves the unpriced out, counted", () => {
    // Opus: 1000×4 + 100k×20 + 1M×0.20 + (100k + 50k unsplit)×5 + 50k×8, per million.
    expect(data.models.find((m) => m.model === "claude-opus-5-5")?.usd).toBe(3.35);
    expect(data.models.find((m) => m.model === "grok-9")).toMatchObject({ priced: false });
    expect(data.dollars).toMatchObject({
      usd: 3.35,
      unpricedTokens: 500,
      pricedTokens: 1_303_000,
      unpricedModels: ["grok-9"],
    });
    expect(data.dollars.prices.fetched).toBe("2026-11-28");
    expect(data.harnesses.map((h) => h.harness)).toEqual(["claude-code", "codex", "grok"]);
  });

  it("finds the busiest day and each day's top harnesses and models", () => {
    expect(data.busiestDay.byTokens).toEqual({
      day: "2026-11-20",
      tokens: 1_301_000,
      sessions: 3,
      subagentSessions: 0,
      requests: 10,
    });
    expect(data.dayMix["2026-11-21"]).toEqual({
      h: [
        ["codex", 2000],
        ["grok", 500],
      ],
      m: [
        ["gpt-6-sol", 2000],
        ["grok-9", 500],
      ],
    });
  });

  it("names repositories, folds folders into no repository and flags public ones", () => {
    expect(data.projectCount).toBe(2);
    expect(data.projects).toEqual([
      {
        project: "acme/app",
        public: true,
        tokens: 1_301_500,
        share: 0.9985,
        sessions: 3,
        compactions: 2,
      },
      {
        project: "no repository",
        public: false,
        tokens: 2000,
        share: 0.0015,
        sessions: 0,
        compactions: 0,
      },
    ]);
  });

  it("puts requests on the viewer's weekday and hour, and adds up active time", () => {
    expect(data.rhythm?.requests[5]?.[0]).toBe(10);
    expect(data.rhythm?.requests[5]?.[10]).toBe(3);
    expect(data.rhythm?.requests.flat().reduce((a, b) => a + b, 0)).toBe(13);
    expect(data.rhythm?.activeHoursPerDay).toEqual({ "2026-11-21": 2 });
    expect(data.agentTime).toEqual({ hours: 2, mainHours: 1, subHours: 1, days: 0.1 });
  });

  it("omits rhythm for subagent requests and turns without main requests", () => {
    const usage = {
      ...report.usage!,
      hours: report.usage!.hours!.map((cell, index) =>
        index === 0 ? { ...cell, requests: 0 } : { ...cell, thread: "subagent" as const },
      ),
    };
    expect(wrappedData({ ...report, usage })?.rhythm).toBeUndefined();
  });

  it("keeps description savings distinct from manual-only savings", () => {
    expect(wrappedFixes(data)).toContainEqual({
      kind: "shorten-descriptions",
      count: 1,
      saves: 110,
    });
    expect(wrappedFixes(data)).toContainEqual({ kind: "hide-manual-only", count: 1, saves: 47 });
  });

  it("omits informational retention findings without edits", () => {
    expect(wrappedFixes(data, "codex").map((fix) => fix.kind)).not.toContain("keep-year");
    expect(wrappedFixes(data).map((fix) => fix.kind)).not.toContain("fit-list");
  });

  it("offers a listing change only for the harness with the settings edit", () => {
    const finding = report.findings.find((entry) => entry.rule === "invisible-skill")!;
    const withEdit = wrappedData({
      ...report,
      findings: [
        {
          ...finding,
          where: [...finding.where, { machine: "laptop", harness: "codex" }],
          fixes: [
            {
              machine: "laptop",
              action: "set",
              path: "~/.claude/settings.json",
              set: { key: "env.SLASH_COMMAND_TOOL_CHAR_BUDGET", value: "16000" },
            },
          ],
        },
      ],
    })!;
    expect(wrappedFixes(withEdit, "claude-code")).toContainEqual({ kind: "fit-list", count: 1 });
    expect(wrappedFixes(withEdit, "codex")).toEqual([]);
  });

  it("reads the skills and fixes of the harnesses with sessions, the one with most tokens first", () => {
    expect(data.derived.headlineHarness).toBe("claude-code");
    expect(Object.keys(data.derived.perHarness)).toEqual(["claude-code", "codex"]);
    const doc = data.doctor.perHarness.find((h) => h.harness === "claude-code")!;
    const back = data.derived.perHarness["claude-code"]!.contextBack;
    expect(back.tokensPerChat).toBe(doc.applyFixes.tokensPerChat);
    const dead = doc.breakdown.find((row) => row.rule === "dead-skill");
    expect(back.removeUnused).toEqual({ items: dead?.items ?? 0, tokens: dead?.tokens ?? 0 });
    expect(doc.mainSessions).toBe(3);
    expect(doc.mainRequests).toBe(10);
    expect(doc.cacheReadUsdPerMTok).toBe(0.2);
    expect(data.skills.every((skill) => skill.harness !== "cursor")).toBe(true);
    const prompt = fixPrompt(data).split("\n");
    expect(prompt[0]).toBe(
      "Apply these loadsheet fixes to my Claude Code setup. Run `npx loadsheet --json` to get the exact edits.",
    );
    expect(prompt).toHaveLength(1 + wrappedFixes(data).length);
  });

  it("is undefined without token usage", () => {
    expect(wrappedData({ ...fleet, usage: undefined })).toBeUndefined();
  });
});

describe("shareableWrapped", () => {
  it("renames every project not known to be public, wherever it appears", () => {
    const local = wrappedData(report, { favicons: { "acme/app": "data:," } })!;
    const shared = shareableWrapped(local);
    expect(shared.projects.map((p) => p.project)).toEqual(["private project", "no repository"]);
    expect(shared.favicons).toEqual({});
    expect(JSON.stringify(shared)).not.toContain("acme/app");
    expect(local.projects[0]?.project).toBe("acme/app");
  });
});
