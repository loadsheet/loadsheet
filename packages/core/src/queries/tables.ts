// The typed rows `loadsheet usage query` reads: each harness's transcript Tally, as the scan cache
// decodes it, and its installed Items. Never a Report's usage, which keeps the heaviest threads and
// the last days of activity only. A column holds a counter, a day or a name the cache or an Item
// already holds, so no query can say more than the cache can.
import type { Cell, Day, Item, SessionCell, Usage } from "@loadsheet/schema";
import { cellUsd } from "../wrapped.ts";

/** One harness's transcripts summed: the parts of kit's Tally a query reads. */
export interface TallyPart {
  /** The harness id. */
  harness: string;
  /** What the harness has installed. */
  items: readonly Item[];
  tally: {
    readonly sessions: readonly SessionCell[];
    readonly cells: readonly Cell[];
    readonly usage?: Usage;
    readonly listedSkills?: readonly { readonly day: Day; readonly item: string }[];
  };
}

export type ColumnType = "text" | "integer" | "real";

/** One request or several, summed by day, harness, entrypoint, project, thread and model. */
export interface TokenRow {
  day: Day;
  harness: string;
  via: string;
  /** The project as the transcript has it: `owner/repo`, a folder key such as `~/work/site`, or `unknown`. */
  project: string;
  thread: "main" | "subagent";
  model: string;
  requests: number;
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  unsplit: number;
  activeSeconds: number;
  /** At list prices (`PRICES`); null for a model with none. */
  usd: number | null;
}

/** Conversations started, a session's main one or a subagent's, by day, harness, entrypoint, project and thread. */
export interface ConversationRow {
  day: Day;
  harness: string;
  via: string;
  project: string;
  thread: "main" | "subagent";
  sessions: number;
  compacted: number;
  compactions: number;
  manualCompactions: number;
}

/** Main sessions started, by day, harness and entrypoint, with their first requests' input tokens. */
export interface SessionRow {
  day: Day;
  harness: string;
  via: string;
  sessions: number;
  /** First-request input tokens, summed over the sessions that reported them. */
  fixedTokens: number;
  /** Sessions that reported them. */
  measured: number;
}

/** Skill invocations, by the model or the user, on the day their session started. */
export interface SkillCallRow {
  day: Day;
  harness: string;
  via: string;
  project: string;
  thread: "main" | "subagent";
  /** `skill:<name>`. */
  item: string;
  calls: number;
}

/** An installed Item of one harness. */
export interface ItemRow {
  harness: string;
  /** `${kind}:${name}`. */
  id: string;
  kind: string;
  name: string;
  scope: string;
  managedBy: string;
  pack: string | null;
  /** Characters every session that lists or loads it pays. */
  listedChars: number;
  /** Characters only a session that invokes it pays. */
  bodyChars: number;
  modelInvocable: number;
}

export interface QueryTables {
  tokens: TokenRow[];
  conversations: ConversationRow[];
  sessions: SessionRow[];
  skillCalls: SkillCallRow[];
  items: ItemRow[];
}

const TOKEN_COLUMNS = {
  day: "text",
  harness: "text",
  via: "text",
  project: "text",
  thread: "text",
  model: "text",
  requests: "integer",
  input: "integer",
  output: "integer",
  reasoning: "integer",
  cacheRead: "integer",
  cacheWrite: "integer",
  cacheWrite5m: "integer",
  cacheWrite1h: "integer",
  unsplit: "integer",
  activeSeconds: "integer",
  usd: "real",
} as const satisfies Record<keyof TokenRow, ColumnType>;

const CONVERSATION_COLUMNS = {
  day: "text",
  harness: "text",
  via: "text",
  project: "text",
  thread: "text",
  sessions: "integer",
  compacted: "integer",
  compactions: "integer",
  manualCompactions: "integer",
} as const satisfies Record<keyof ConversationRow, ColumnType>;

const SESSION_COLUMNS = {
  day: "text",
  harness: "text",
  via: "text",
  sessions: "integer",
  fixedTokens: "integer",
  measured: "integer",
} as const satisfies Record<keyof SessionRow, ColumnType>;

const SKILL_CALL_COLUMNS = {
  day: "text",
  harness: "text",
  via: "text",
  project: "text",
  thread: "text",
  item: "text",
  calls: "integer",
} as const satisfies Record<keyof SkillCallRow, ColumnType>;

const ITEM_COLUMNS = {
  harness: "text",
  id: "text",
  kind: "text",
  name: "text",
  scope: "text",
  managedBy: "text",
  pack: "text",
  listedChars: "integer",
  bodyChars: "integer",
  modelInvocable: "integer",
} as const satisfies Record<keyof ItemRow, ColumnType>;

/** Each table's SQL name, its key in `QueryTables`, and its columns in order. */
export const QUERY_TABLES = [
  { name: "tokens", key: "tokens", columns: TOKEN_COLUMNS },
  { name: "conversations", key: "conversations", columns: CONVERSATION_COLUMNS },
  { name: "sessions", key: "sessions", columns: SESSION_COLUMNS },
  { name: "skill_calls", key: "skillCalls", columns: SKILL_CALL_COLUMNS },
  { name: "items", key: "items", columns: ITEM_COLUMNS },
] as const satisfies readonly {
  name: string;
  key: keyof QueryTables;
  columns: Record<string, ColumnType>;
}[];

/** The days, and optionally the harnesses, the tables keep. */
export interface TableRange {
  since: Day;
  until: Day;
  harnesses?: readonly string[];
}

/**
 * The rows of every table from each harness's Tally and Items, inside `range`. A skill call
 * counts only when an Item or a listing names its skill, as in a Scan: its name comes from
 * transcript text.
 */
export const queryTables = (parts: readonly TallyPart[], range: TableRange): QueryTables => {
  const wanted = (harness: string) => !range.harnesses || range.harnesses.includes(harness);
  const inRange = (day: Day) => day >= range.since && day <= range.until;
  const tables: QueryTables = {
    tokens: [],
    conversations: [],
    sessions: [],
    skillCalls: [],
    items: [],
  };
  for (const { harness, items, tally } of parts) {
    if (!wanted(harness)) continue;
    for (const item of items) {
      tables.items.push({
        harness,
        id: item.id,
        kind: item.ref.kind,
        name: item.ref.name,
        scope: item.scope,
        managedBy: item.managedBy,
        pack: item.pack ?? null,
        listedChars: item.chars.listed,
        bodyChars: item.chars.body,
        modelInvocable: item.modelInvocable ? 1 : 0,
      });
    }
    for (const cell of tally.sessions) {
      if (!inRange(cell.day) || !wanted(cell.harness)) continue;
      const { day, via, sessions, fixedTokens, measured } = cell;
      tables.sessions.push({ day, harness: cell.harness, via, sessions, fixedTokens, measured });
    }
    const usage = tally.usage;
    if (!usage) continue;
    for (const cell of usage.tokens) {
      if (!inRange(cell.day) || !wanted(cell.harness)) continue;
      tables.tokens.push({
        day: cell.day,
        harness: cell.harness,
        via: cell.via,
        project: cell.project,
        thread: cell.thread,
        model: cell.model,
        requests: cell.requests,
        input: cell.input,
        output: cell.output,
        reasoning: cell.reasoning,
        cacheRead: cell.cacheRead,
        cacheWrite: cell.cacheWrite,
        cacheWrite5m: cell.cacheWrite5m,
        cacheWrite1h: cell.cacheWrite1h,
        unsplit: cell.unsplit ?? 0,
        activeSeconds: cell.activeSeconds ?? 0,
        usd: cellUsd(cell) ?? null,
      });
    }
    for (const cell of usage.sessions) {
      if (!inRange(cell.day) || !wanted(cell.harness)) continue;
      tables.conversations.push({
        day: cell.day,
        harness: cell.harness,
        via: cell.via,
        project: cell.project,
        thread: cell.thread,
        sessions: cell.sessions,
        compacted: cell.compacted,
        compactions: cell.compactions,
        manualCompactions: cell.manualCompactions,
      });
    }
    const named = new Set([
      ...items.map((item) => item.id),
      ...tally.cells.filter((cell) => cell.sessions > 0).map((cell) => cell.item),
      ...(tally.listedSkills ?? []).map((listed) => listed.item),
    ]);
    for (const cell of usage.skills ?? []) {
      if (!inRange(cell.day) || !wanted(cell.harness) || !named.has(cell.item)) continue;
      const { day, via, project, thread, item, calls } = cell;
      tables.skillCalls.push({ day, harness: cell.harness, via, project, thread, item, calls });
    }
  }
  return tables;
};
