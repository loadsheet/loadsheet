import { defineQuery, periods, titled, type QueryRow } from "./query.ts";

export const subagentCost = defineQuery({
  id: "subagent-cost",
  title: "Subagent cost by type and model",
  why: "Which subagent types, on which models, take the most tokens, and how large each request's context is: where a cheaper model or a smaller brief saves the most.",
  when: "After changing subagent definitions, their models or how often agents delegate, with --split-at the day of the change.",
  related: ["spend-share", "wakes"],
  run: (tables, options) => {
    const subagents = tables.runs.filter((row) => row.thread === "subagent");
    const sections = periods(options.splitAt).map(({ name, has }) => {
      const groups = new Map<
        string,
        {
          type: string;
          model: string;
          agents: Set<string>;
          requests: number;
          tokens: number;
          context: number;
        }
      >();
      for (const row of subagents) {
        if (!has(row.day)) continue;
        const type = row.agentType ?? "(untyped)";
        const key = `${type}\u0000${row.model}`;
        const group = groups.get(key) ?? {
          type,
          model: row.model,
          agents: new Set<string>(),
          requests: 0,
          tokens: 0,
          context: 0,
        };
        group.agents.add(`${row.harness} ${row.id} ${row.agent}`);
        group.requests += row.requests;
        group.tokens += row.tokens;
        group.context += row.context;
        groups.set(key, group);
      }
      const rows: QueryRow[] = [...groups.values()]
        .sort((a, b) => b.tokens - a.tokens || (a.type < b.type ? -1 : +(a.type > b.type)))
        .map((group) => ({
          type: group.type,
          model: group.model,
          subagents: group.agents.size,
          requests: group.requests,
          tokens: group.tokens,
          context: group.requests ? Math.round(group.context / group.requests) : null,
        }));
      return {
        title: titled("Subagents", name),
        columns: [
          { key: "type", label: "type" },
          { key: "model", label: "model" },
          { key: "subagents", label: "subagents", format: "count" as const },
          { key: "requests", label: "requests", format: "count" as const },
          { key: "tokens", label: "tokens", format: "tokens" as const },
          { key: "context", label: "mean context", format: "tokens" as const },
        ],
        rows,
      };
    });
    let requests = 0;
    let typed = 0;
    let runTokens = 0;
    for (const row of subagents) {
      requests += row.requests;
      runTokens += row.tokens;
      if (row.agentType !== null) typed += row.requests;
    }
    const harnesses = new Set(subagents.map((row) => row.harness));
    let tokens = 0;
    for (const row of tables.tokens) {
      if (row.thread === "subagent" && harnesses.has(row.harness))
        tokens += row.input + row.output + row.cacheRead + row.cacheWrite + row.unsplit;
    }
    return {
      sections,
      coverage: [
        {
          join: "subagent requests whose type is known",
          matched: typed,
          total: requests,
          unit: "requests",
        },
        {
          join: "subagent tokens (tokens table) found in runs",
          matched: Math.min(runTokens, tokens),
          total: tokens,
          unit: "tokens",
        },
      ],
      notes: [
        "Mean context: input and cache tokens per request, the prompt each request sent.",
        "A subagent whose transcript does not name it adds no runs, so its tokens are in the tokens table only.",
        "(untyped): the call that started the subagent was not read, as when it started before the range.",
      ],
    };
  },
});
