import { parseReport } from "@loadsheet/schema";
import { describe, expect, it } from "vite-plus/test";
import example from "../../../examples/report.example.json";
import { agentPrompt, evidence, fixView } from "../src/lib/report";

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
      "(on server): Shorten the memory index to under 30 lines and 4,000 characters. To locate it, run: locate-server",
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
  expect(lines).toHaveLength(7);
  for (const machine of machines) {
    const labeled = lines.filter((line) => line.includes(`(on ${machine})`));
    expect(labeled).toEqual([
      expect.stringContaining(`run: heavy-${machine}`),
      expect.stringContaining(`archive-${machine}`),
      expect.stringContaining(`run: index-${machine}`),
    ]);
    expect(labeled[2]).toContain("Shorten");
  }
});
