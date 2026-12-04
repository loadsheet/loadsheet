// Keys, sort order and blank cells of the counters `Accumulator` sums: each cell is found by a key
// of its fields joined with SEP, and every list comes out sorted by that key.
import type {
  Day,
  UsageActivityCell,
  UsageHourCell,
  UsageLimitCell,
  UsagePullCell,
  UsageSessionCell,
  UsageSkillCell,
  UsageSubagentCell,
  UsageThreadCell,
  UsageTokenCell,
  UsageToolCell,
  UsageTurnCell,
  UsageWakeCell,
} from "@loadsheet/schema";
import type { VersionSeen, WakeCell, WindowSeen } from "./fold.ts";

export const SEP = "\u0000";
export const sessionKey = (cell: { day: Day; harness: string; via: string }) =>
  [cell.day, cell.harness, cell.via].join(SEP);
export const cellKey = (cell: { day: Day; harness: string; via: string; item: string }) =>
  [cell.day, cell.harness, cell.via, cell.item].join(SEP);
export const usageSessionKey = (cell: UsageSessionCell) =>
  [cell.day, cell.harness, cell.via, cell.project, cell.thread].join(SEP);
export const usageTokenKey = (cell: UsageTokenCell) =>
  [cell.day, cell.harness, cell.via, cell.project, cell.thread, cell.model].join(SEP);
export const usageTurnKey = (cell: UsageTurnCell) =>
  [cell.day, cell.harness, cell.via, cell.project, cell.thread].join(SEP);
export const usageHourKey = (cell: UsageHourCell) =>
  [cell.day, cell.harness, cell.thread, String(cell.hour).padStart(2, "0")].join(SEP);
export const usageToolKey = (cell: UsageToolCell) =>
  [cell.day, cell.harness, cell.thread, cell.tool].join(SEP);
export const usageSkillKey = (cell: UsageSkillCell) =>
  [cell.day, cell.harness, cell.via, cell.project, cell.thread, cell.item].join(SEP);
export const usageSubagentKey = (cell: UsageSubagentCell) =>
  [cell.day, cell.harness, cell.via, cell.type, cell.model].join(SEP);
export const usageWakeKey = (cell: UsageWakeCell) =>
  [cell.day, cell.harness, cell.via, cell.id, cell.kind].join(SEP);
export const usageThreadKey = (cell: UsageThreadCell) =>
  [cell.day, cell.harness, cell.via, cell.project, cell.id].join(SEP);
export const titleKey = (title: { harness: string; id: string }) =>
  [title.harness, title.id].join(SEP);
export const activityKey = (cell: Omit<UsageActivityCell, "runs">) =>
  [cell.harness, cell.id, cell.via, cell.agent ?? "", cell.project, cell.model].join(SEP);
export const threadTokenKey = (cell: {
  day: Day;
  harness: string;
  id: string;
  agent?: string;
  via: string;
  project: string;
  model: string;
}) =>
  [cell.day, cell.harness, cell.id, cell.agent ?? "", cell.via, cell.project, cell.model].join(SEP);
export const threadToolKey = (cell: {
  day: Day;
  harness: string;
  id: string;
  agent?: string;
  tool: string;
}) => [cell.day, cell.harness, cell.id, cell.agent ?? "", cell.tool].join(SEP);
export const threadCompactionKey = (cell: {
  day: Day;
  harness: string;
  id: string;
  thread: "main" | "subagent";
  agent?: string;
}) => [cell.day, cell.harness, cell.id, cell.thread, cell.agent ?? ""].join(SEP);
export const agentKey = (agent: { harness: string; id: string; agent: string }) =>
  [agent.harness, agent.id, agent.agent].join(SEP);
/** The UTC day of a time in seconds since the epoch. */
export const dayOfSeconds = (seconds: number): Day =>
  new Date(seconds * 1000).toISOString().slice(0, 10);
export const firstKey = (first: { harness: string; id: string }) =>
  [first.harness, first.id].join(SEP);
export const wakeKey = (cell: Omit<WakeCell, "wakes">) =>
  [cell.day, cell.harness, cell.via, cell.project, cell.id, cell.kind].join(SEP);
export const usageLimitKey = (cell: UsageLimitCell) =>
  [cell.day, cell.harness, String(cell.windowMinutes).padStart(9, "0")].join(SEP);
export const usagePullKey = (cell: UsagePullCell) =>
  [cell.day, cell.harness, cell.via, cell.project, cell.model].join(SEP);
export const versionKey = (seen: VersionSeen) => [seen.harness, seen.day, seen.version].join(SEP);
export const windowKey = (seen: WindowSeen) =>
  [seen.harness, seen.day, String(seen.tokens).padStart(12, "0")].join(SEP);

export const byKey = <T>(key: (value: T) => string) => {
  return (a: T, b: T) => {
    const left = key(a);
    const right = key(b);
    return left < right ? -1 : left > right ? 1 : 0;
  };
};

/** `values` in the order `byKey(key)` gives, working out each key once. */
export const sortedBy = <T>(values: Iterable<T>, key: (value: T) => string): T[] =>
  Array.from(values, (value) => ({ key: key(value), value }))
    .sort(byKey((entry) => entry.key))
    .map((entry) => entry.value);

/** A first and a last day, inclusive. */
export type Span = readonly [Day, Day];

export const inSpan = (span: Span | false | undefined): ((day: Day) => boolean) =>
  span === false ? () => false : span ? (day) => day >= span[0] && day <= span[1] : () => true;

const TONE = ["spoke", "yelled", "shouted", "swore", "thanked"] as const;

type Tone = { readonly [K in (typeof TONE)[number]]?: number };

/** Adds tone counters into `cell`, each written only when some are counted, so cells without them keep their shape. */
export const addTone = (cell: UsageTurnCell, from: Tone): void => {
  for (const key of TONE) if (from[key]) cell[key] = (cell[key] ?? 0) + from[key];
};

/** The cell at `key`, set to `blank` when there is none yet. */
export const cellIn = <T>(cells: Map<string, T>, key: string, blank: T): T => {
  const cell = cells.get(key);
  if (cell) return cell;
  cells.set(key, blank);
  return blank;
};
