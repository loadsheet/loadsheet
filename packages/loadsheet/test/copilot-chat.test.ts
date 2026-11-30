import { buildReport } from "@loadsheet/core";
import { copilotChat } from "@loadsheet/harnesses";
import { buildScan, foldFacts, memoryFiles } from "@loadsheet/kit";
import { defaultConfig, parseReport, parseScan } from "@loadsheet/schema";
import { expect, it } from "vite-plus/test";

it("validates the scan and report for a Windows portable Copilot Chat profile", async () => {
  const place = { home: "C:\\Users\\Synthetic", env: { VSCODE_PORTABLE: "D:\\Portable" } };
  const mcp = "D:/Portable/user-data/User/mcp.json";
  const items = await copilotChat.machine!.inventory(
    memoryFiles({
      [mcp]: JSON.stringify({ servers: { windows: {} } }),
      "~/.copilot/skills/review/SKILL.md": "---\nname: review\ndescription: Review changes.\n---\n",
    }),
    place,
  );
  const tool = "loadsheet@test";
  const now = new Date("2026-11-29T23:00:00.000Z");
  const scan = parseScan(
    buildScan({
      machine: "windows",
      scannedAt: now.toISOString(),
      tool,
      window: ["2026-11-29", "2026-11-29"],
      harnesses: [
        {
          harness: copilotChat.id,
          signals: copilotChat.signals,
          installed: true,
          items,
          tally: foldFacts(copilotChat.id, []),
        },
      ],
    }),
  );
  expect(scan.items).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ id: "mcp:windows", path: mcp }),
      expect.objectContaining({ id: "skill:review", path: expect.stringMatching(/^~\//u) }),
    ]),
  );
  const report = buildReport({ scans: [scan], config: defaultConfig, now, tool });
  expect(parseReport(JSON.parse(JSON.stringify(report)))).toEqual(report);
  expect(JSON.stringify(report)).not.toContain("Synthetic");
});
