import { harnessName } from "../summary.ts";
import { defineQuery, periods, titled, type QueryRow } from "./query.ts";

export const firstTurnContext = defineQuery({
  id: "first-turn-context",
  title: "First-turn context",
  why: "How many input tokens a recorded session's first request carries before any work, including subagent sessions where the harness records them.",
  when: "After adding or trimming instructions, skills or MCP servers, with --split-at the day of the change.",
  related: ["skill-weight", "spend-share"],
  run: (tables, options) => {
    let sessions = 0;
    let measured = 0;
    const sections = periods(options.splitAt).map(({ name, has }) => {
      const harnesses = new Map<string, { sessions: number; measured: number; tokens: number }>();
      for (const row of tables.sessions) {
        if (!has(row.day)) continue;
        const each = harnesses.get(row.harness) ?? { sessions: 0, measured: 0, tokens: 0 };
        each.sessions += row.sessions;
        each.measured += row.measured;
        each.tokens += row.fixedTokens;
        harnesses.set(row.harness, each);
        sessions += row.sessions;
        measured += row.measured;
      }
      const rows: QueryRow[] = [...harnesses]
        .sort(([a, x], [b, y]) => y.sessions - x.sessions || (a < b ? -1 : +(a > b)))
        .map(([harness, each]) => ({
          harness: harnessName(harness),
          sessions: each.sessions,
          measured: each.measured,
          mean: each.measured ? Math.round(each.tokens / each.measured) : null,
        }));
      return {
        title: titled("Recorded sessions", name),
        columns: [
          { key: "harness", label: "harness" },
          { key: "sessions", label: "sessions", format: "count" as const },
          { key: "measured", label: "measured", format: "count" as const },
          { key: "mean", label: "mean first turn", format: "tokens" as const },
        ],
        rows,
      };
    });
    return {
      sections,
      coverage: [
        {
          join: "recorded sessions that reported their first request's tokens",
          matched: measured,
          total: sessions,
          unit: "sessions",
        },
      ],
      notes: [
        "A mean: the cache keeps a sum and a count per day, so there is no median or spread.",
        "First turn: the first request's input, cache read and cache write tokens.",
      ],
    };
  },
});
