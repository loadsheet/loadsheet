import { parseReport, type Fix } from "@loadsheet/schema";
import { describe, expect, it } from "vite-plus/test";
import example from "../../../examples/report.example.json";
import {
  agentPrompt,
  evidence,
  findingPrompt,
  fixesOn,
  fixView,
  fixViews,
} from "../src/lib/report";

describe("the fix for a heavy memory index", () => {
  const report = parseReport(example);
  const finding = report.findings.find((f) => f.rule === "heavy-memory")!;
  const path = "~/.claude/projects/~-work-monorepo/memory/MEMORY.md";
  it("reports measured size without claiming the index was loaded", () => {
    expect(evidence({ ...finding, evidence: { lines: 250, chars: 30_000 } }, report)).toBe(
      "250 lines and 30,000 characters on disk. Session loads are not verified.",
    );
  });
  const text = (lines: number, chars: number) =>
    fixView(
      {
        ...finding,
        fixes: [{ ...finding.fixes[0]!, run: undefined }],
        evidence: { ...finding.evidence, lines, chars },
      },
      report,
    )?.text;

  it("names the limit the index is over, or both", () => {
    const { maxLines, maxChars } = finding.evidence as Record<string, number>;
    expect(text(maxLines! + 1, 10)).toBe(`Shorten ${path} to under ${maxLines} lines`);
    expect(text(1, maxChars! + 1)).toBe(
      `Shorten ${path} to under ${maxChars!.toLocaleString("en-US")} characters`,
    );
    expect(text(maxLines! + 1, maxChars! + 1)).toBe(
      `Shorten ${path} to under ${maxLines} lines and ${maxChars!.toLocaleString("en-US")} characters`,
    );
  });

  it("keeps the shortening limits when the fix has a read-only locator", () => {
    const fix = { ...finding.fixes[0]!, run: "node -e 'console.log(123)'" };
    const view = fixView({ ...finding, fixes: [fix] }, report);
    expect(view).toEqual({
      type: "ask",
      text: `Shorten the memory index to under 30 lines and 4,000 characters. To locate it, run: ${fix.run}`,
    });
  });

  it("includes the character limit for an oversized copy grouped with a line-heavy copy", () => {
    const prompt = agentPrompt(
      [
        {
          ...finding,
          evidence: {
            lines: 31,
            chars: 100,
            maxLines: 30,
            maxChars: 4_000,
            oversizedBytes: 1_100_000,
          },
          fixes: [
            { ...finding.fixes[0]!, machine: "laptop", run: "locate-laptop" },
            { ...finding.fixes[0]!, machine: "server", run: "locate-server" },
          ],
        },
      ],
      report,
    );
    expect(prompt).toContain(
      "On server: Shorten the memory index to under 30 lines and 4,000 characters. To locate it, run: locate-server",
    );
  });
});

it("copies each memory command with its own machine, including the stale index edit", () => {
  const report = parseReport(example);
  const heavy = report.findings.find((finding) => finding.rule === "heavy-memory")!;
  const stale = report.findings.find((finding) => finding.rule === "stale-memory")!;
  const [archive, shorten] = stale.fixes;
  const machines = ["laptop", "server"];
  const prompt = agentPrompt(
    [
      {
        ...heavy,
        fixes: machines.map((machine) => ({
          ...heavy.fixes[0]!,
          machine,
          run: `heavy-${machine}`,
        })),
      },
      {
        ...stale,
        item: heavy.item,
        fixes: machines.flatMap((machine) => [
          { ...archive!, machine, run: `archive-${machine}` },
          { ...shorten!, machine, run: `index-${machine}` },
        ]),
      },
    ],
    report,
  );
  const lines = prompt.split("\n");
  expect(lines).toHaveLength(9);
  for (const machine of machines) {
    const labeled = lines.filter((line) => line.includes(`On ${machine}:`));
    expect(labeled).toEqual([
      expect.stringContaining(`run: heavy-${machine}`),
      expect.stringContaining(`archive-${machine}`),
      expect.stringContaining(`run: index-${machine}`),
    ]);
    expect(labeled[2]).toContain("Shorten");
  }
});

describe("the fix for a long skill description", () => {
  const report = parseReport(example);
  const finding = report.findings.find((f) => f.rule === "expensive-description")!;
  const limit = report.config.rules["expensive-description"].maxChars.toLocaleString("en-US");
  const view = (extra: Partial<Fix>) =>
    fixView({ ...finding, fixes: [{ ...finding.fixes[0]!, ...extra }] }, report)?.text;

  it("asks to shorten a hand-made skill where it is", () => {
    expect(view({ managedBy: undefined, pack: undefined })).toBe(
      `Shorten the description of the api-designer skill in ${finding.fixes[0]!.path} to ${limit} characters`,
    );
  });

  it("copies separate shortening targets and groups only identical advice", () => {
    const installed = { ...finding.fixes[0]!, managedBy: "skills", pack: "acme/skills" } as const;
    const fleet = {
      ...finding,
      fixes: [
        { ...installed, machine: "laptop", managedBy: undefined, pack: undefined },
        { ...installed, machine: "server" },
        { ...installed, machine: "desktop" },
        { ...installed, machine: "other", pack: "other/skills" },
      ],
    };
    const [header, ...lines] = agentPrompt([fleet], report).split("\n");
    const [local, shared, other] = fixViews(fleet, report).map((view) => view.text);
    expect(header).toContain("3 fixes");
    expect(local).toContain(
      `On laptop: Shorten the description of the api-designer skill in ${installed.path}`,
    );
    expect(local).not.toContain("acme/skills");
    expect(shared).toMatch(/On server and desktop: .* in acme\/skills .*npx skills update/u);
    expect(other).toMatch(/On other: .* in other\/skills/u);
    expect(lines[0]).toMatch(/^1\. Long description: api-designer\. /u);
    expect(lines.slice(1)).toEqual([local, shared, other].map((text) => `   Fix: ${text}`));
  });

  it.each([
    ["claude-code", "~/.claude/skills/api-designer/SKILL.md", "acme/skills"],
    ["codex", "acme/skills", "~/.claude/skills/api-designer/SKILL.md"],
  ])("only shows and copies shortening targets for %s", (harness, included, excluded) => {
    const installed = { ...finding.fixes[0]!, machine: "laptop" };
    const scopedReport = {
      ...report,
      findings: [
        {
          ...finding,
          where: ["claude-code", "codex"].map((harness) => ({ machine: "laptop", harness })),
          fixes: [
            {
              ...installed,
              harnesses: ["claude-code"],
              path: "~/.claude/skills/api-designer/SKILL.md",
              managedBy: undefined,
              pack: undefined,
            },
            { ...installed, harnesses: ["codex"], managedBy: "skills", pack: "acme/skills" },
            { ...installed, harnesses: ["claude-code", "codex"], pack: "shared/skills" },
            { ...installed, harnesses: undefined, pack: "unscoped/skills" },
          ] satisfies Fix[],
        },
      ],
    };
    const findings = fixesOn(scopedReport, harness);
    const views = findings.flatMap((f) => fixViews(f, scopedReport));
    expect(views).toHaveLength(3);
    const prompt = agentPrompt(findings, scopedReport);
    for (const text of [views.map((view) => view.text).join("\n"), prompt]) {
      expect(text).toContain(included);
      expect(text).toContain("shared/skills");
      expect(text).toContain("unscoped/skills");
      expect(text).not.toContain(excluded);
    }
  });

  it.each([
    [
      { managedBy: "skills", pack: "acme/skills" },
      "in acme/skills (or ask its author): `npx skills update` replaces the installed copy",
    ],
    [
      { managedBy: "fleetrc", pack: "mine" },
      "in fleetrc's mine source: an edit of the installed copy blocks fleetrc's later syncs",
    ],
    [
      { managedBy: "plugin", pack: "tools" },
      "in the tools plugin's source (or ask its author): a plugin update replaces the installed copy",
    ],
  ] as const)("sends the change to the source of a managed skill (%o)", (managed, where) => {
    expect(view(managed)).toBe(
      `Shorten the description of the api-designer skill to ${limit} characters ${where}`,
    );
  });
});

describe("the prompt each finding copies", () => {
  const report = parseReport(example);
  const unused = report.findings.find((f) => f.rule === "dead-skill" && f.fixes.length)!;

  it("says what was found, why it matters, and the fix, ready to paste", () => {
    const prompt = findingPrompt(unused, report);
    const [head, found, , fixHead, ...rest] = prompt.split("\n");
    expect(head).toMatch(/^loadsheet found this in my .+ setup:$/u);
    expect(found).toContain(`Never used: ${unused.item!.replace(/^skill:/u, "")}.`);
    expect(found).toContain(evidence(unused, report));
    expect(found).toContain("a skill nobody uses costs tokens in every chat");
    expect(found).toContain(
      `saves about ${unused.savesTokens!.value.toLocaleString("en-US")} tokens`,
    );
    expect(fixHead).toMatch(/^The fix(es)?:$/u);
    const view = fixView(unused, report)!;
    expect(rest.join("\n")).toContain(view.text);
    expect(prompt.endsWith("tell me what changed.")).toBe(true);
  });

  it("leads each fix with its machine when the finding holds on several", () => {
    const fixes = ["laptop", "server"].map((machine) => ({
      ...unused.fixes[0]!,
      machine,
      run: `fix-${machine}`,
    }));
    const prompt = findingPrompt({ ...unused, fixes }, report);
    expect(prompt).toContain("- On laptop and server: fix-laptop");
  });

  it("names the pack when the finding has no machine", () => {
    expect(findingPrompt({ ...unused, where: [] }, report)).toMatch(
      /^loadsheet found this in this skill pack:/u,
    );
  });
});
