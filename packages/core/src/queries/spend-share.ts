import { PRICES } from "../wrapped.ts";
import { defineQuery, percentOf, periods, titled, type QueryRow } from "./query.ts";
import type { TokenRow } from "./tables.ts";

const tokensOf = (row: TokenRow) =>
  row.input + row.output + row.cacheRead + row.cacheWrite + row.unsplit;

/** Requests, tokens and dollars by `key`, heaviest in dollars first, with each one's share of the priced dollars. */
const shareBy = (rows: readonly TokenRow[], key: (row: TokenRow) => string): QueryRow[] => {
  const groups = new Map<string, { requests: number; tokens: number; usd: number | null }>();
  for (const row of rows) {
    const name = key(row);
    const group = groups.get(name) ?? { requests: 0, tokens: 0, usd: null };
    group.requests += row.requests;
    group.tokens += tokensOf(row);
    if (row.usd !== null) group.usd = (group.usd ?? 0) + row.usd;
    groups.set(name, group);
  }
  const priced = [...groups.values()].reduce((sum, group) => sum + (group.usd ?? 0), 0);
  return [...groups]
    .sort(
      ([a, x], [b, y]) =>
        (y.usd ?? -1) - (x.usd ?? -1) || y.tokens - x.tokens || (a < b ? -1 : +(a > b)),
    )
    .map(([name, group]) => ({
      name,
      requests: group.requests,
      tokens: group.tokens,
      usd: group.usd,
      share: group.usd === null ? null : percentOf(group.usd, priced),
    }));
};

const COLUMNS = (name: string) => [
  { key: "name", label: name },
  { key: "requests", label: "requests", format: "count" as const },
  { key: "tokens", label: "tokens", format: "tokens" as const },
  { key: "usd", label: "list $", format: "usd" as const },
  { key: "share", label: "share", format: "percent" as const },
];

export const spendShare = defineQuery({
  id: "spend-share",
  title: "Spend by model and thread",
  why: "Which models and which threads, main conversations or subagents, the tokens would cost at list prices: where a cheaper model or fewer subagents saves the most.",
  when: "After changing models, subagent use or instructions, with --split-at the day of the change.",
  related: ["first-turn-context", "skill-weight"],
  run: (tables, options) => {
    const sections = periods(options.splitAt).flatMap(({ name, has }) => {
      const rows = tables.tokens.filter((row) => has(row.day));
      return [
        {
          title: titled("Models", name),
          columns: COLUMNS("model"),
          rows: shareBy(rows, (row) => row.model),
        },
        {
          title: titled("Threads", name),
          columns: COLUMNS("thread"),
          rows: shareBy(rows, (row) => row.thread),
        },
      ];
    });
    let priced = 0;
    let total = 0;
    for (const row of tables.tokens) {
      total += tokensOf(row);
      if (row.usd !== null) priced += tokensOf(row);
    }
    return {
      sections,
      coverage: [{ join: "tokens with a list price", matched: priced, total, unit: "tokens" }],
      notes: [
        `List prices of ${PRICES.fetched}: what the tokens would cost on the API, not what was paid.`,
        "Shares are of the priced dollars; a model with no list price shows none.",
      ],
    };
  },
});
