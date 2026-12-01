import { findQuery, queryTables } from "@loadsheet/core";
import { codexTranscripts } from "@loadsheet/harnesses";
import { foldFacts, threadHash } from "@loadsheet/kit";
import { describe, expect, it } from "vite-plus/test";

const day = "2026-11-21";
const start = Date.parse(`${day}T10:00:00Z`) / 1000;
const time = (offset: number) => new Date((start + offset) * 1000).toISOString();
const line = (offset: number, type: string, payload: Record<string, unknown>) =>
  JSON.stringify({ timestamp: time(offset), type, payload });
const started = (offset: number) =>
  line(offset, "event_msg", { type: "task_started", started_at: start + offset });
const user = (offset: number, content: Record<string, unknown>) =>
  line(offset, "response_item", { type: "message", role: "user", content: [content] });
const text = (offset: number, message: string) =>
  user(offset, { type: "input_text", text: message });
const tokens = (offset: number, total: number) =>
  line(offset, "event_msg", {
    type: "token_count",
    info: { total_token_usage: { input_tokens: total, output_tokens: 0, total_tokens: total } },
  });

describe("Codex spend after a pull link", () => {
  it.each([
    [
      "watch update and image alone",
      "Update on pull request #12 (https://github.com/owner/repo/pull/12), which T3 Code is watching for you:\nChecks passed.",
      { type: "input_image", image_url: "data:image/png;base64,private-image" },
      false,
    ],
    [
      "final watch message and ordinary text",
      "Pull request #12 (https://github.com/owner/repo/pull/12) was merged into main, so T3 Code stopped watching it.",
      { type: "input_text", text: "Update on pull request #12 please" },
      true,
    ],
    [
      "failed watch read",
      "T3 Code stopped watching pull request #12 (https://github.com/owner/repo/pull/12) because it could not read the pull request.",
      { type: "input_text", text: "Update on pull request #12 please" },
      true,
    ],
    [
      "unusable watch host",
      "T3 Code stopped watching pull request #12 (https://github.com/owner/repo/pull/12) because the source control host is unavailable.",
      { type: "input_image", image_url: "data:image/png;base64,private-image" },
      false,
    ],
  ])("includes generated work but stops at human input: %s", (_, watch, prompt, spoken) => {
    const id = "codex-session";
    const lines = [
      line(0, "session_meta", { id, timestamp: time(0), originator: "T3 Code", source: "cli" }),
      started(5),
      text(6, "Open a pull request"),
      tokens(7, 100),
      started(400),
      text(401, watch),
      tokens(402, 600),
      started(410),
      user(411, prompt),
      tokens(412, 1_300),
    ];
    const state = codexTranscripts.initial();
    const facts = lines.flatMap((entry) =>
      codexTranscripts.parse(entry, state, { home: "/home/u", env: {} }),
    );
    const usage = facts.filter((fact) => fact.type === "usage-tokens");
    expect(usage.map((fact) => fact.since)).toEqual([start + 6, start + 6, start + 411]);
    expect(facts.filter((fact) => fact.type === "usage-turn" && fact.spoke)).toHaveLength(
      spoken ? 2 : 1,
    );
    expect(JSON.stringify(facts)).not.toContain("private-image");
    const tables = queryTables(
      [{ harness: "codex", items: [], tally: foldFacts("codex", facts) }],
      { since: day, until: day },
      {
        pulls: [
          {
            day,
            id: threadHash(id),
            linkedAt: start + 10,
            state: "open",
            harness: "codex",
            via: "t3-code",
            project: "owner/repo",
            model: "unknown",
          },
        ],
      },
    );
    const answer = findQuery("spend-after-pull")!.run(tables, {});
    expect(answer.sections[0]!.rows).toEqual([
      { state: "open", pulls: 1, spent: 1, tokens: 500, mean: 500, max: 500 },
    ]);
  });
});
