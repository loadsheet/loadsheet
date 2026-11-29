import { usageTotals } from "@loadsheet/core";
import { shareableReport, type Report as ReportData, type Usage } from "@loadsheet/schema";
import { createSSRApp, h } from "vue";
import { RouterView, createMemoryHistory, createRouter } from "vue-router";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vite-plus/test";
import { heatOf } from "../src/lib/table";
import { usageDaily, usageRows } from "../src/lib/usage";
import {
  Fixes,
  Report,
  ReportShell,
  Usage as UsageView,
  createLoadsheet,
  exampleReport,
} from "../src/index";

// The usage page as Nuxt renders it on its server, under the report's routes.
async function render(url: string, report: ReportData = exampleReport, shared = false) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "home", component: { render: () => null } },
      { path: "/wrapped", name: "wrapped", component: { render: () => null } },
      {
        path: "/report",
        component: ReportShell,
        children: [
          { path: "", name: "report", component: Report },
          { path: "fixes", name: "fixes", component: Fixes },
          { path: "usage", name: "usage", component: UsageView },
        ],
      },
    ],
  });
  const loadsheet = createLoadsheet({ report, shareBase: () => "https://loadsheet.dev/" });
  loadsheet.shared.value = shared;
  const app = createSSRApp({ render: () => h(RouterView) })
    .use(loadsheet)
    .use(router);
  await router.push(url);
  await router.isReady();
  return renderToString(app);
}

const names = (html: string) =>
  [...html.matchAll(/<span class="nm">([^<]*)<\/span>/g)].map((match) => match[1]);
/** The text of each cell in the table row whose name is `name`. */
const cells = (html: string, name: string) => {
  const row = html
    .replace(/<!--.*?-->/g, "")
    .split("<tr")
    .find((each) => each.includes(`<span class="nm">${name}</span>`));
  return [...(row ?? "").matchAll(/<td[^>]*>(.*?)<\/td>/g)].map((match) =>
    match[1]!.replace(/<[^>]+>/g, "").trim(),
  );
};
const labels = (rows: ReturnType<typeof usageRows>) =>
  rows.map((row) => (row.t === "more" ? `+${row.n}` : row.label));

describe("the usage page", () => {
  it("sums every harness, then lists one row per org, as loadsheet usage counts them", async () => {
    const html = await render("/report/usage");
    expect(html).toContain("22 sessions, 69.1M tokens");
    expect(html).toContain("By org and project, 2026-11-20 to 2026-11-22, on 2 of 3 machines.");
    expect(names(html)).toEqual(["acme", "no repository", "All harnesses"]);
    expect(html).toContain("plus 22 subagent sessions");
    // acme: 14 + 5 sessions, 3 + 1 compacted, 68.6M of 69.1M tokens; no share column.
    expect(cells(html, "acme").slice(0, 4)).toEqual(["acme", "19", "21%", "68.6M"]);
    expect(html).not.toContain(">Share<");
    // Rows that open say whether they are; "no repository" holds no projects to open onto.
    expect(html.match(/aria-expanded="false"/g)).toHaveLength(2);
  });

  it("leaves the harness switch out of its header, since it counts every harness", async () => {
    expect(await render("/report")).toMatch(/aria-label="Harness"/);
    expect(await render("/report/usage")).not.toMatch(/aria-label="Harness"/);
  });

  it("sorts by any count, and leaves the compaction rate untinted", async () => {
    const html = await render("/report/usage");
    const sorted = html
      .replace(/<!--.*?-->/g, "")
      .match(/<th[^>]*aria-sort="descending"[^>]*>.*?<\/th>/);
    expect(sorted?.[0]).toMatch(/class="on sh"/);
    expect(sorted?.[0]).toContain("Tokens");
    // Compactions aren't observed for every session, so the compaction rate is a plain number.
    expect(html).not.toContain("heat");
    expect(html).not.toMatch(/<tr[^>]*class="[^"]*\blow\b/);
  });

  it("asks one question per tab and keeps the tab in the address", async () => {
    // With no threads kept apart and no pull requests, the page has one tab and no tab list.
    const { pulls: _, ...usage } = exampleReport.usage!;
    expect(await render("/report/usage", { ...exampleReport, usage })).not.toContain(
      'aria-label="Usage"',
    );
    const thread = (id: string, tokens: number) => ({
      day: "2026-11-22",
      harness: "claude-code",
      via: "cli",
      project: "acme/web",
      id,
      requests: 3,
      tokens,
    });
    const withThreads: ReportData = {
      ...exampleReport,
      usage: {
        ...usage,
        threads: [thread("a", 2_000_000), thread("b", 500_000)],
        titles: [{ harness: "claude-code", id: "a", title: "Fix the login form" }],
      },
    };
    const projects = await render("/report/usage", withThreads);
    expect(projects).toContain('aria-label="Usage"');
    expect(projects).toContain("22 sessions, 69.1M tokens");
    const threads = await render("/report/usage?tab=threads", withThreads);
    expect(threads).toContain("2 threads, 2.5M tokens");
    expect(threads).toContain("By thread,");
    expect(threads).toContain("Fix the login form");
  });

  it("puts the skill calls in a tab of their own, the sunburst over the shared cells", async () => {
    const skill = (project: string, item: string, calls: number) => ({
      day: "2026-11-22",
      harness: "claude-code",
      via: "cli",
      project,
      thread: "main" as const,
      item,
      calls,
    });
    const withSkills: ReportData = {
      ...exampleReport,
      usage: {
        ...exampleReport.usage!,
        skills: [skill("acme/web", "skill:review", 30), skill("acme/app", "skill:deploy", 12)],
      },
    };
    expect(await render("/report/usage")).not.toContain("Skill calls");
    const projects = await render("/report/usage", withSkills);
    expect(projects).toContain(">Skill calls<");
    expect(projects).not.toContain('class="sb"');
    const html = await render("/report/usage?tab=skills", withSkills);
    expect(html).toContain("42 skill calls");
    expect(html).toContain("By harness, project and skill,");
    expect(html).toContain('class="sb-chart"');
    expect(html).toMatch(/aria-sort="descending"><button[^>]*class="on sh"[^>]*><!--\[-->Calls/);
    expect(html).toContain('class="tcell"');
    // A skill unused in two harnesses reads as two rows: each names its harness, not just a dot.
    expect(html).toMatch(/class="sb-dh-n">(Claude Code|Codex)</);
  });

  it("shows what each model's pull requests became, and places the models with enough of them", async () => {
    const html = (await render("/report/usage?tab=pulls")).replace(/<!--.*?-->/g, "");
    // 92 opened, 70 merged.
    expect(html).toContain("92 pull requests, 76% merged");
    expect(html).toContain("What do the columns count?");
    // The scatter places Opus (46) and Codex (34); Sonnet has 12, under 30, and is left out.
    const scatter = html.match(/<figure class="psc"[^>]*aria-label="([^"]*)"/)?.[1] ?? "";
    expect(scatter).toContain("claude-opus-4-5, 63% one-shot, 0.9 follow-ups");
    expect(scatter).toContain("gpt-5.1-codex, 41% one-shot, 1.7 follow-ups");
    expect(scatter).not.toContain("claude-sonnet-4-5");
    // Sonnet keeps its counts and only its rates go untinted; against all models' 74%, Opus merges 82% in a day and Codex 55%.
    expect(cells(html, "claude-sonnet-4-5")[0]).toBe("claude-sonnet-4-5");
    expect(html).toMatch(/<tr><td><span class="nm">claude-sonnet-4-5.*?class="r num heat low"/);
    expect(html).toMatch(/class="r num heat up"[^>]*>\s*82%<span class="dl">\+8 pt/);
    expect(html).toMatch(/class="r num heat dn"[^>]*>\s*55%<span class="dl">−19 pt/);
    expect(html).toMatch(/<tr class="all"><td><span class="nm">All models/);
  });

  it("tells a shared report that usage stays on the user's machines", async () => {
    const html = await render("/report/usage", shareableReport(exampleReport), true);
    expect(html).toContain("Usage stays on your machines");
    expect(html).toContain("npx loadsheet usage");
    expect(html).not.toContain("acme");
  });

  it("says so when no session counted anything", async () => {
    const html = await render("/report/usage", {
      ...exampleReport,
      usage: { sessions: [], tokens: [] },
    });
    expect(html).toContain("Nothing to count yet");
  });

  it("is linked from the header only when the report has usage", async () => {
    const own = await render("/report");
    expect(own).toMatch(/<nav class="pages" aria-label="Report pages">/);
    expect(own).toContain('href="/report/usage"');
    expect(own).toContain("See your </span>Wrapped");
    const shared = await render("/report", shareableReport(exampleReport), true);
    expect(shared).toContain("5 fixes");
    expect(shared).not.toContain('href="/report/usage"');
    expect(shared).not.toContain("Wrapped");
  });
});

describe("the usage table's rows", () => {
  const totals = usageTotals(exampleReport.usage);

  it("open an org onto its projects and close it again", () => {
    const open = new Set<string>();
    expect(labels(usageRows(totals, open, new Set()))).toEqual([
      "acme",
      "no repository",
      "All harnesses",
    ]);
    open.add("org:acme");
    const rows = usageRows(totals, open, new Set());
    expect(labels(rows)).toEqual([
      "acme",
      "acme/web",
      "acme/api",
      "no repository",
      "All harnesses",
    ]);
    expect(rows.find((row) => row.key === "org:acme")).toMatchObject({ open: true });
    open.delete("org:acme");
    expect(labels(usageRows(totals, open, new Set()))).toHaveLength(3);
  });

  it("open the total onto each harness", () => {
    expect(labels(usageRows(totals, new Set(["all"]), new Set()))).toEqual([
      "acme",
      "no repository",
      "All harnesses",
      "Claude Code",
      "Codex",
    ]);
  });

  it("name the one harness instead of a total that opens onto it", () => {
    const one = usageTotals({
      ...exampleReport.usage!,
      sessions: exampleReport.usage!.sessions.filter((cell) => cell.harness === "claude-code"),
      tokens: exampleReport.usage!.tokens.filter((cell) => cell.harness === "claude-code"),
    });
    expect(usageRows(one, new Set(["all"]), new Set()).at(-1)).toMatchObject({
      label: "Claude Code",
      canOpen: false,
      open: false,
    });
  });

  it("fold an org's projects past the top five behind one row", () => {
    const usage: Usage = {
      sessions: [],
      tokens: Array.from({ length: 8 }, (_, index) => ({
        ...exampleReport.usage!.tokens[0]!,
        project: `acme/p${index}`,
        input: 1000 * (8 - index),
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
      })),
    };
    const many = usageTotals(usage);
    const open = new Set(["org:acme"]);
    const folded = usageRows(many, open, new Set());
    expect(labels(folded).slice(0, -1)).toEqual([
      "acme",
      "acme/p0",
      "acme/p1",
      "acme/p2",
      "acme/p3",
      "acme/p4",
      "+3",
    ]);
    expect(folded.at(-2)).toMatchObject({ t: "more", tokens: 6000 });
    expect(usageRows(many, open, new Set(["org:acme"]))).toHaveLength(10);
  });

  it("sort each list by the column picked, and fold orgs past the top five", () => {
    const usage: Usage = {
      sessions: Array.from({ length: 8 }, (_, index) => ({
        ...exampleReport.usage!.sessions.find((cell) => cell.thread === "main")!,
        project: `org${index}/repo`,
        sessions: index + 1,
      })),
      tokens: Array.from({ length: 8 }, (_, index) => ({
        ...exampleReport.usage!.tokens[0]!,
        project: `org${index}/repo`,
        input: 1000 * (8 - index),
        output: 0,
        cacheRead: 0,
        cacheWrite: 0,
      })),
    };
    const many = usageTotals(usage);
    const rows = usageRows(many, new Set(), new Set());
    expect(labels(rows)).toEqual([
      "org0",
      "org1",
      "org2",
      "org3",
      "org4",
      "+3",
      expect.any(String),
    ]);
    const bySessions = usageRows(
      many,
      new Set(),
      new Set(["orgs"]),
      (a, b) => b.sessions - a.sessions,
    );
    expect(labels(bySessions).slice(0, 3)).toEqual(["org7", "org6", "org5"]);
  });
});

describe("the usage table's cells", () => {
  it("sum each row's tokens per day over the last 30 days", () => {
    const daily = usageDaily(exampleReport.usage);
    const all = daily.get("all")!;
    expect(all).toHaveLength(30);
    expect(all.reduce((a, b) => a + b, 0)).toBe(usageTotals(exampleReport.usage).all.tokens);
    expect(daily.get("org:acme")!.reduce((a, b) => a + b, 0)).toBeGreaterThan(0);
    expect(daily.get("org:acme:acme/web")).toBeDefined();
  });

  it("tint a rate by its distance from the All row, in the direction that is better", () => {
    expect(heatOf(41, 18, 23, "lower", 0, "pt")).toEqual({ level: 1, tone: "dn", delta: "+23 pt" });
    expect(heatOf(50, 25, 50, "higher", 0, "pt")).toMatchObject({ level: 0.5, tone: "up" });
    expect(heatOf(1.8, 4.4, 2.6, "lower", 1)).toMatchObject({ tone: "up", delta: "−2.6" });
    expect(heatOf(18.2, 18, 5, "lower")).toEqual({ level: 0, delta: "" });
  });
});
