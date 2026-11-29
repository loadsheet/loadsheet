import type { Coverage, Line, Sheet, Usage } from "@loadsheet/schema";
import { createSSRApp, h } from "vue";
import { renderToString } from "vue/server-renderer";
import { expect, it } from "vite-plus/test";
import SkillCoverage from "../src/components/SkillCoverage.vue";

/** `n` global Codex skills, each called only in o/a while Codex also runs in o/b: `n` moves. */
const render = (n: number) => {
  const names = Array.from({ length: n }, (_, i) => `skill:s${i}`);
  const usage: Usage = {
    sessions: ["o/a", "o/b"].map((project) => ({
      day: "2026-11-20",
      harness: "codex",
      via: "cli",
      project,
      thread: "main",
      sessions: 5,
      compacted: 0,
      compactions: 0,
      manualCompactions: 0,
    })),
    tokens: [],
    skills: names.map((item) => ({
      day: "2026-11-20",
      harness: "codex",
      via: "cli",
      project: "o/a",
      thread: "main",
      item,
      calls: 1,
    })),
  };
  const lines = names.map(
    (item): Line => ({
      item,
      ref: { kind: "skill", name: item.slice(6) },
      scope: "user",
      machines: ["m"],
      chars: { listed: 400, body: 0 },
      tokens: { value: 100, basis: "estimated" },
      exposure: { sessions: 10, share: 1, bare: 0 },
      use: { byModel: 1, byUser: 0 },
    }),
  );
  const sheets = [{ harness: "codex", sessions: 10, lines } as unknown as Sheet];
  const readings = [
    { machine: "m", harness: "codex", signals: { modelUse: "exact" } } as unknown as Coverage,
  ];
  return renderToString(
    createSSRApp({
      render: () =>
        h(SkillCoverage, {
          usage,
          sheets,
          harness: null,
          readings,
          partial: false,
          span: "in the last 30 days",
        }),
    }),
  );
};
const moveRows = (html: string) => html.match(/class="cv-pch mono"/g)?.length ?? 0;

it("lists six moves whole, and folds seven after the top five", async () => {
  const six = await render(6);
  expect(moveRows(six)).toBe(6);
  expect(six).not.toMatch(/Show 1 more/);

  const seven = await render(7);
  expect(moveRows(seven)).toBe(5);
  expect(seven).toMatch(/Show 2 more/);
});
