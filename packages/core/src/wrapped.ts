import {
  TURN_LENGTH_SECONDS,
  type Day,
  type Report,
  type Sheet,
  type UsageHourCell,
  type UsageLimitCell,
  type UsageSessionCell,
  type UsageTokenCell,
  type UsageTurnCell,
} from "@loadsheet/schema";
import {
  concerns,
  fixesFor,
  harnessName,
  SETTINGS,
  survivingDescriptions,
  tally,
  unionSavings,
} from "./summary.ts";
import { NO_REPOSITORY } from "./usage-view.ts";
import { daysBetween } from "./common.ts";

// The data loadsheet Wrapped tells its story from: the Report's usage, sheets and findings summed
// into totals, dollars at list prices, days, projects, models, harnesses, skills, the fixes and
// the hours worked. Counters and names only, never transcript text.

/** A model's list prices in USD per million tokens. */
export interface ModelPrice {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  /** The page the prices come from. */
  source: string;
  /** What the price leaves out, such as a long-context tier. */
  note?: string;
}

/** A price table and when it was read. */
export interface PriceTable {
  /** The day the prices were read from their sources. */
  fetched: Day;
  unit: "USD per MTok";
  sources: string[];
  /** Prices by model id, as the harnesses name the models. */
  models: Record<string, ModelPrice>;
}

const ANTHROPIC = "https://platform.claude.com/docs/en/about-claude/pricing";
const OPENAI = "https://developers.openai.com/api/docs/pricing";
const anthropic = (
  input: number,
  cacheWrite5m: number,
  cacheWrite1h: number,
  cacheRead: number,
  output: number,
): ModelPrice => ({ input, output, cacheRead, cacheWrite5m, cacheWrite1h, source: ANTHROPIC });
// OpenAI bills no cache writes, and Codex reports none.
const openai = (input: number, cacheRead: number, output: number): ModelPrice => ({
  input,
  output,
  cacheRead,
  cacheWrite5m: input,
  cacheWrite1h: input,
  source: OPENAI,
  note: "short context (<=272K input tokens)",
});

/** List prices, standard tier, as read on the `fetched` day. Models missing here are left unpriced. */
export const PRICES: PriceTable = {
  fetched: "2026-11-28",
  unit: "USD per MTok",
  sources: [ANTHROPIC, OPENAI],
  models: {
    "claude-fable-5-2": anthropic(8, 10, 16, 0.2, 40),
    "claude-fable-5-1": anthropic(10, 12.5, 20, 0.25, 50),
    "claude-opus-5-5": anthropic(4, 5, 8, 0.2, 20),
    "claude-opus-4-8": anthropic(5, 6.25, 10, 0.5, 25),
    "claude-sonnet-5-5": anthropic(2, 2.5, 4, 0.1, 10),
    "claude-haiku-5-5": {
      ...anthropic(0.1, 0.125, 0.2, 0.01, 0.5),
      note: "prompts <=100K tokens tier; >100K costs 5x",
    },
    "claude-haiku-4-5-20251001": anthropic(1, 1.25, 2, 0.1, 5),
    "gpt-6.2-astra": openai(8, 0.4, 40),
    "gpt-6.2-sol": openai(2, 0.1, 10),
    "gpt-6.1-sol": openai(2, 0.1, 10),
    "gpt-6.1-terra": openai(1, 0.05, 5),
    "gpt-6-astra": openai(10, 1, 50),
    "gpt-6-sol": openai(2, 0.2, 10),
    "gpt-6-luna": openai(0.1, 0.01, 0.5),
  },
};

const CAVEATS = [
  "List prices, standard tier, global routing, no batch/fast-mode; what the same tokens would cost on the API, not what was paid (subscriptions).",
  "Long-context tiers (GPT >272K input, Haiku 5.5 >100K) are not applied: cells are aggregates, so $ for those models is a lower bound.",
  "Models with no Anthropic or OpenAI list price, such as Grok and Gemini, are not priced, and neither are tokens with no input, output or cache split.",
];

/** Token counters summed over cells. `tokens` is input + output + cache read + cache write + unsplit. */
export interface WrappedTokens {
  input: number;
  output: number;
  reasoning: number;
  cacheRead: number;
  cacheWrite: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  unsplit: number;
  requests: number;
  tokens: number;
}

export interface WrappedWindow {
  /** The Report's window. */
  report: [Day, Day];
  /** The first and last day each harness has usage on. */
  perHarness: Record<string, { firstDay: Day; lastDay: Day }>;
  firstDay: Day;
  lastDay: Day;
  /** Days from firstDay to lastDay, both counted. */
  days: number;
  /** Days with any usage. */
  activeDays: number;
  /** The window the Report was asked for, in days. */
  requestedDays: number;
  /** Days of usage kept when `--days` cut usage history to them; absent when it keeps every day, so firstDay is the oldest chat. */
  usageDays?: number;
}

export interface WrappedModel {
  model: string;
  harnesses: string[];
  tokens: number;
  share: number;
  requests: number;
  split: Pick<
    WrappedTokens,
    "input" | "output" | "cacheRead" | "cacheWrite" | "cacheWrite5m" | "cacheWrite1h"
  >;
  priced: boolean;
  /** Absent when the model has no price. */
  usd?: number;
}

export interface WrappedHarness {
  harness: string;
  tokens: number;
  share: number;
  /** Main conversations. */
  sessions: number;
  subagentSessions: number;
  compactions: number;
  /** Its priced models' tokens at list prices. */
  usd: number;
}

export interface WrappedDay {
  day: Day;
  tokens: number;
  /** Main conversations started that day. */
  sessions: number;
  subagentSessions: number;
  requests: number;
}

export interface WrappedProject {
  /** `owner/repo`, or `no repository` for every folder that is none. */
  project: string;
  /** Whether the repository is public, when `WrappedOptions.isPublic` says. */
  public?: boolean;
  tokens: number;
  share: number;
  /** Main conversations. */
  sessions: number;
  compactions: number;
}

export interface WrappedSkill {
  name: string;
  harness: string;
  pack?: string;
  installed: boolean;
  managedBy?: string;
  tokens: number;
  tokensBasis: "measured" | "estimated";
  uses: number;
  byModel: number;
  byUser: number;
  lastUsed?: Day;
  sessionsExposed: number;
  exposureShare: number;
}

/** Items and the tokens a chat would save, with that as a share of 200k tokens. */
export interface WrappedSaving {
  items: number;
  tokensPerChat: number;
  pct200k: number;
}

export interface WrappedDoctorHarness {
  harness: string;
  /** Tokens a chat starts with now; absent when no session reported it. */
  startsWith?: number;
  contextWindow: number;
  startsWithPct200k?: number;
  /** One row per rule with a fix, the most tokens first. A skill can be in two rows. */
  breakdown: { rule: string; items: number; tokens: number }[];
  /** Findings with a fix, each item counted once. */
  applyFixes: WrappedSaving & { pctOwnWindow: number };
  /** Findings with no fix: the person's call. */
  needsYourOk: WrappedSaving;
  all: WrappedSaving;
  mainSessions: number;
  mainRequests: number;
  /** Its cache-read price, weighted by cache-read tokens over its priced models. */
  cacheReadUsdPerMTok: number;
  /** The savings at that price: once per main session, or once per main request. */
  usd: { applyFixes: number; all: number; applyFixesPerRequest: number; allPerRequest: number };
}

/** A finding about a harness's settings, with the values its fixes set. */
export interface WrappedSettingsFix {
  rule: string;
  harness: string;
  evidence: Record<string, number>;
  set: ({ key: string; value: string | number | boolean } | undefined)[];
}

export interface WrappedDoctor {
  perHarness: WrappedDoctorHarness[];
  total: WrappedDoctorHarness["usd"];
  settingsFixes: WrappedSettingsFix[];
}

/** The context a harness's chats would get back from its fixes. */
export interface WrappedContextBack {
  tokensPerChat: number;
  pct200k: number;
  items: number;
  removeUnused: { items: number; tokens: number };
  trimDescriptions: { items: number; tokens: number };
  withYourOk: { tokensPerChat: number; pct200k: number };
  contextWindow: number;
  startsWith?: number;
  mainRequests: number;
  perRequestTokens: number;
  perRequestUsd: number;
  withYourOkPerRequestTokens: number;
  withYourOkPerRequestUsd: number;
}

/** A harness's skill figures; never summed across harnesses. */
export interface WrappedDerivedHarness {
  /** Skills installed in the harness. */
  installed: number;
  /** Of those, the ones never used in it. */
  neverUsed: { count: number; tokensPerChat: number };
  /** The median tokens per chat among its installed skills; heavy is strictly above. */
  heavyThreshold: number;
  heavyUnused: {
    count: number;
    tokensPerChat: number;
    top: { name: string; tokens: number }[];
  };
  topUsedSkills: { name: string; uses: number; tokens: number }[];
  /** Whether the harness records skill calls; without it, zero uses means unmeasured, not unused. */
  usesMeasured: boolean;
  contextBack: WrappedContextBack;
}

export interface WrappedDerived {
  /** The harness with the most tokens among those with a sheet. */
  headlineHarness?: string;
  perHarness: Record<string, WrappedDerivedHarness>;
}

export interface WrappedRhythm {
  /** Requests per local weekday, Monday first, and local hour. */
  requests: number[][];
  /** Local hours with any request, per local day. */
  activeHoursPerDay: Record<Day, number>;
}

/** Time at work: gaps of at most 300 seconds between a conversation's requests, added up. */
export interface WrappedAgentTime {
  hours: number;
  mainHours: number;
  subHours: number;
  /** `hours` in days of 24 hours. */
  days: number;
}

/**
 * Conversations working at once, subagents included, averaged over an hour: an hour's seconds of
 * work divided by 3,600. A conversation works from a request until the next one at most 300 s later.
 */
export interface WrappedTogether {
  /** The mean of each day's busiest hour. */
  avgPeak: number;
  /** The busiest hour of all. */
  peak: number;
  /** When `peak` began, as a local ISO time to the minute. */
  peakAt: string;
  /** The UTC day `peak` fell on, the `perDay` bar it belongs to; `perDay` rounds, so its maximum can tie. */
  peakDay: Day;
  /** Each UTC day's busiest hour, for days with any work. */
  perDay: Record<Day, number>;
}

/** How long a turn took, from your message to the agent's last step before your next one. */
export interface WrappedTurnLengths {
  count: number;
  /** Read off the buckets, so as close as a bucket's edges. */
  medianSeconds: number;
  p90Seconds: number;
  /** Turns per length, shortest first, one bucket per `TURN_LENGTH_SECONDS` edge. */
  buckets: { label: string; n: number }[];
}

/** What a plan's weekly limit held, at API prices. Only Codex reports how full its limit is. */
export interface WrappedLimits {
  harness: string;
  /** Weeks whose peak is known: a week a reset day leaves unsure is left out of every field. */
  weeks: number;
  /** Of those weeks, the ones that reached 100%. */
  maxedWeeks: number;
  usdPer1Pct: number;
  usdFullWeek: number;
  /** Times Claude Code answered with its usage-limit message. */
  claudeReached: number;
  /** Each week's fullest point and what it held. */
  perWeek: { resetsAt: number; peakPct: number; usd: number }[];
}

/**
 * Prompts and sessions in one harness, and how many of them had a yell. Only prompts you wrote
 * count: a brief an agent wrote to a delegated one is not yours.
 */
export interface WrappedToneCount {
  /** Prompts you wrote on a main conversation. */
  prompts: number;
  yelled: number;
  /** Main conversations with at least one prompt you wrote. */
  sessions: number;
  /** Main conversations with at least one prompt where you yelled. */
  sessionsYelled: number;
}

/**
 * Your prompts' tone in the harnesses that read it (Claude Code and Codex), counted on your
 * machine; no prompt text is kept. A prompt yelled when it is in capitals, swears or insults, or
 * says you are fed up ("bro", "wtf", "otra vez?!").
 */
export interface WrappedTone extends WrappedToneCount {
  /** Prompts mostly in capitals. */
  shouted: number;
  /** Prompts with a swear word or an insult, in English or Spanish. */
  swore: number;
  /** Prompts with please or thanks. */
  thanked: number;
  /** Per harness with enough prompts and sessions to give a rate. */
  perHarness: Record<string, WrappedToneCount>;
}

/** A day's top two harnesses and models by tokens, as `[id, tokens]`. */
export interface WrappedDayMix {
  h: [string, number][];
  m: [string, number][];
}

export interface WrappedData {
  schema: "loadsheet-wrapped/1";
  generatedAt: string;
  tool: string;
  window: WrappedWindow;
  totals: WrappedTokens & {
    sessions: { main: number; subagent: number; all: number };
    compactions: number;
    manualCompactions: number;
    /** Main conversations that compacted at least once. */
    sessionsCompacted: number;
  };
  dollars: {
    usd: number;
    pricedTokens: number;
    unpricedTokens: number;
    /** Models with no price, left out of `usd`. */
    unpricedModels: string[];
    prices: PriceTable;
    caveats: string[];
  };
  perDay: WrappedDay[];
  busiestDay: { byTokens: WrappedDay; bySessions: WrappedDay };
  dayMix: Record<Day, WrappedDayMix>;
  /** The 36 projects with the most tokens. */
  projects: WrappedProject[];
  /** Projects with any tokens, every folder that is no repository counted as one. */
  projectCount: number;
  models: WrappedModel[];
  harnesses: WrappedHarness[];
  skills: WrappedSkill[];
  doctor: WrappedDoctor;
  derived: WrappedDerived;
  /** Absent when no request has a known time. */
  rhythm?: WrappedRhythm;
  /** Absent when no request has a known gap. */
  agentTime?: WrappedAgentTime;
  /** Each of the four below is absent when there is too little data for it to say anything. */
  together?: WrappedTogether;
  turnLengths?: WrappedTurnLengths;
  limits?: WrappedLimits;
  tone?: WrappedTone;
  /** SVG logos by provider or harness key, painted in currentColor; the page fills them in. */
  icons?: Record<string, string>;
  /** Favicons by project, as data URIs; the page fills them in. */
  favicons?: Record<string, string>;
}

export interface WrappedOptions {
  /** The time zone the rhythm is in, as an IANA name; the runtime's own by default. */
  timeZone?: string;
  /** Prices to use instead of `PRICES`. */
  prices?: PriceTable;
  /** Whether a repository is public; projects get no `public` flag without it. */
  isPublic?: (project: string) => boolean | undefined;
  icons?: Record<string, string>;
  favicons?: Record<string, string>;
}

const PROJECTS = 36;
const TOP = 5;
const BASE = 200_000;

const round = (n: number, digits: number) => {
  const scale = 10 ** digits;
  return Math.round(n * scale) / scale;
};
const share = (part: number, whole: number) => (whole ? round(part / whole, 4) : 0);
const pct = (part: number, whole: number) => round((part / whole) * 100, 2);

const totalOf = (cell: UsageTokenCell) =>
  cell.input + cell.output + cell.cacheRead + cell.cacheWrite + (cell.unsplit ?? 0);

const sumTokens = (cells: UsageTokenCell[]): WrappedTokens => {
  const out: WrappedTokens = {
    input: 0,
    output: 0,
    reasoning: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheWrite5m: 0,
    cacheWrite1h: 0,
    unsplit: 0,
    requests: 0,
    tokens: 0,
  };
  for (const cell of cells) {
    out.input += cell.input;
    out.output += cell.output;
    out.reasoning += cell.reasoning;
    out.cacheRead += cell.cacheRead;
    out.cacheWrite += cell.cacheWrite;
    out.cacheWrite5m += cell.cacheWrite5m;
    out.cacheWrite1h += cell.cacheWrite1h;
    out.unsplit += cell.unsplit ?? 0;
    out.requests += cell.requests;
    out.tokens += totalOf(cell);
  }
  return out;
};

/** A cell's tokens at list prices, unsplit cache writes at the 5-minute rate; undefined with no price. */
export const cellUsd = (cell: UsageTokenCell, prices: PriceTable = PRICES): number | undefined => {
  const price = prices.models[cell.model];
  if (!price) return undefined;
  const rest = cell.cacheWrite - cell.cacheWrite5m - cell.cacheWrite1h;
  return (
    (cell.input * price.input +
      cell.output * price.output +
      cell.cacheRead * price.cacheRead +
      (cell.cacheWrite5m + rest) * price.cacheWrite5m +
      cell.cacheWrite1h * price.cacheWrite1h) /
    1e6
  );
};

const groupBy = <T>(items: T[], key: (item: T) => string) => {
  const groups = new Map<string, T[]>();
  for (const item of items) {
    const id = key(item);
    const group = groups.get(id);
    if (group) group.push(item);
    else groups.set(id, [item]);
  }
  return groups;
};

const add = (map: Map<string, number>, key: string, n: number) =>
  map.set(key, (map.get(key) ?? 0) + n);

/** A usage project as Wrapped names it: the repository, else `no repository`. */
const projectOf = (project: string) =>
  project.split("/").length === 2 &&
  project !== "unknown" &&
  !project.startsWith("~") &&
  !project.startsWith("/")
    ? project
    : NO_REPOSITORY;

const median = (values: number[]) => {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

const saving = (found: { items: number; tokensPerChat: number }): WrappedSaving => ({
  ...found,
  pct200k: pct(found.tokensPerChat, BASE),
});

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

/** Requests per local weekday and hour, and local hours at work per local day. */
const rhythmOf = (report: Report, timeZone?: string): WrappedRhythm | undefined => {
  const hours = (report.usage?.hours ?? []).filter(
    (cell) => cell.thread === "main" && cell.requests > 0,
  );
  if (!hours.length) return undefined;
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    hourCycle: "h23",
  });
  const requests = WEEKDAYS.map(() => Array.from({ length: 24 }, () => 0));
  const worked = new Map<Day, Set<number>>();
  for (const cell of hours) {
    const parts = Object.fromEntries(
      format
        .formatToParts(Date.parse(`${cell.day}T${String(cell.hour).padStart(2, "0")}:00:00Z`))
        .map((part) => [part.type, part.value]),
    );
    const weekday = WEEKDAYS.indexOf(parts.weekday!);
    const hour = Number(parts.hour) % 24;
    requests[weekday]![hour]! += cell.requests;
    const day = `${parts.year}-${parts.month}-${parts.day}`;
    const set = worked.get(day) ?? new Set<number>();
    set.add(hour);
    worked.set(day, set);
  }
  const activeHoursPerDay: Record<Day, number> = {};
  for (const day of [...worked.keys()].sort()) activeHoursPerDay[day] = worked.get(day)!.size;
  return { requests, activeHoursPerDay };
};

/** The local day and hour a UTC hour begins at, as `YYYY-MM-DDTHH`. */
const localHourOf = (format: Intl.DateTimeFormat, day: Day, hour: number): string => {
  const parts = Object.fromEntries(
    format
      .formatToParts(Date.parse(`${day}T${String(hour).padStart(2, "0")}:00:00Z`))
      .map((part) => [part.type, part.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}T${String(Number(parts.hour) % 24).padStart(2, "0")}`;
};

/** Days with any work below which the agents-at-once slide has no typical day to show. */
const TOGETHER_DAYS = 3;

const togetherOf = (report: Report, timeZone?: string): WrappedTogether | undefined => {
  const format = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  });
  // Seconds of work per UTC hour, every harness and thread together
  const seconds = new Map<string, { day: Day; hour: number; seconds: number }>();
  for (const cell of report.usage?.hours ?? []) {
    if (!cell.activeSeconds) continue;
    const key = `${cell.day}T${cell.hour}`;
    const entry = seconds.get(key) ?? { day: cell.day, hour: cell.hour, seconds: 0 };
    entry.seconds += cell.activeSeconds;
    seconds.set(key, entry);
  }
  const perDay: Record<Day, number> = {};
  let peak: { day: Day; hour: number; seconds: number } | undefined;
  for (const entry of [...seconds.values()].sort((a, b) =>
    a.day === b.day ? a.hour - b.hour : a.day < b.day ? -1 : 1,
  )) {
    perDay[entry.day] = Math.max(perDay[entry.day] ?? 0, round(entry.seconds / 3600, 1));
    if (!peak || entry.seconds > peak.seconds) peak = entry;
  }
  const days = Object.values(perDay);
  if (!peak || days.length < TOGETHER_DAYS) return undefined;
  return {
    avgPeak: round(days.reduce((a, n) => a + n, 0) / days.length, 1),
    peak: round(peak.seconds / 3600, 1),
    peakAt: `${localHourOf(format, peak.day, peak.hour)}:00`,
    peakDay: peak.day,
    perDay,
  };
};

/** Timed turns below which a median says little. */
const TURN_LENGTH_TURNS = 50;

const TURN_LENGTH_LABELS = [
  "<30s",
  "30s–1m",
  "1–2m",
  "2–5m",
  "5–10m",
  "10–20m",
  "20–30m",
  "30–60m",
  "1–2h",
  "2h+",
];

/** Main conversations' turns by length, from the turn cells' `longer` counts. */
const turnLengthsOf = (cells: UsageTurnCell[]): WrappedTurnLengths | undefined => {
  const longer = TURN_LENGTH_SECONDS.map(() => 0);
  for (const cell of cells) {
    if (cell.thread !== "main" || !cell.longer) continue;
    cell.longer.forEach((n, i) => (longer[i]! += n));
  }
  const count = longer[0]!;
  if (count < TURN_LENGTH_TURNS) return undefined;
  const buckets = TURN_LENGTH_LABELS.map((label, i) => ({
    label,
    n: longer[i]! - (longer[i + 1] ?? 0),
  }));
  // The length below which a share `q` of the turns ended, spread evenly inside its bucket
  const quantile = (q: number) => {
    const target = q * count;
    let below = 0;
    for (const [i, { n }] of buckets.entries()) {
      if (n && below + n >= target) {
        const from = TURN_LENGTH_SECONDS[i]!;
        const to = TURN_LENGTH_SECONDS[i + 1] ?? from;
        return Math.round(from + ((to - from) * (target - below)) / n);
      }
      below += n;
    }
    return TURN_LENGTH_SECONDS.at(-1)!;
  };
  return { count, medianSeconds: quantile(0.5), p90Seconds: quantile(0.9), buckets };
};

/** The harnesses whose readers count tone; any other harness's prompts would only dilute the rate. */
const TONE_HARNESSES = ["claude-code", "codex"];
/** Prompts below which the tone slide has no rate to show. */
const TONE_PROMPTS = 50;
/** Sessions a harness needs for a row of its own; below 30 one yell moves its rate more than 3 points. */
const TONE_HARNESS_SESSIONS = 30;

const toneOf = (turns: UsageTurnCell[], sessions: UsageSessionCell[]): WrappedTone | undefined => {
  const counts = new Map<string, WrappedToneCount>();
  const kinds = new Map<string, { shouted: number; swore: number; thanked: number }>();
  const countOf = (harness: string) => {
    const count = counts.get(harness) ?? { prompts: 0, yelled: 0, sessions: 0, sessionsYelled: 0 };
    counts.set(harness, count);
    return count;
  };
  for (const cell of turns) {
    if (cell.thread !== "main" || !TONE_HARNESSES.includes(cell.harness)) continue;
    const count = countOf(cell.harness);
    count.prompts += cell.spoke ?? 0;
    count.yelled += cell.yelled ?? 0;
    const kind = kinds.get(cell.harness) ?? { shouted: 0, swore: 0, thanked: 0 };
    kind.shouted += cell.shouted ?? 0;
    kind.swore += cell.swore ?? 0;
    kind.thanked += cell.thanked ?? 0;
    kinds.set(cell.harness, kind);
  }
  for (const cell of sessions) {
    if (cell.thread !== "main" || !TONE_HARNESSES.includes(cell.harness)) continue;
    const count = countOf(cell.harness);
    count.sessions += cell.spoke ?? 0;
    count.sessionsYelled += cell.yelled ?? 0;
  }
  // the headline counts every chat; only harnesses with enough chats get a row to compare
  const total: WrappedToneCount = { prompts: 0, yelled: 0, sessions: 0, sessionsYelled: 0 };
  const perHarness: Record<string, WrappedToneCount> = {};
  let shouted = 0;
  let swore = 0;
  let thanked = 0;
  for (const [harness, count] of [...counts].sort(([a], [b]) => (a < b ? -1 : 1))) {
    for (const key of Object.keys(total) as (keyof WrappedToneCount)[]) total[key] += count[key];
    const kind = kinds.get(harness);
    shouted += kind?.shouted ?? 0;
    swore += kind?.swore ?? 0;
    thanked += kind?.thanked ?? 0;
    if (count.sessions >= TONE_HARNESS_SESSIONS) perHarness[harness] = count;
  }
  if (total.prompts < TONE_PROMPTS || !total.yelled || !Object.keys(perHarness).length)
    return undefined;
  return { ...total, shouted, swore, thanked, perHarness };
};

const agentTimeOf = (cells: UsageTokenCell[]): WrappedAgentTime | undefined => {
  let main = 0;
  let sub = 0;
  for (const cell of cells) {
    if (cell.thread === "main") main += cell.activeSeconds ?? 0;
    else sub += cell.activeSeconds ?? 0;
  }
  if (!main && !sub) return undefined;
  const hours = Math.round((main + sub) / 3600);
  return {
    hours,
    mainHours: Math.round(main / 3600),
    subHours: Math.round(sub / 3600),
    days: round((main + sub) / 86_400, 1),
  };
};

const WEEK_MINUTES = 10_080;

/** Weekly windows with a reading below which a price per 1% rests on a single week. */
const LIMIT_WEEKS = 2;

// Codex reads how full its weekly window is; a day keeps its latest reading and that day's peak.
// Days that name the same reset belong to one window, and the window holds those days' Codex spend.
// A day the window started on also holds the end of the window before. Its latest reading is the
// new window's. Its peak could be the old window's, and the new one's when higher than the latest
// reading: a window whose own peak stays below it is unsure and left out, since its real peak, and
// whether it reached 100%, is unknown. The day's spend is one window's only when all its Codex
// requests fall on one side of the reset; otherwise, or without hour counters, neither window's
// spend is exact.
const limitsOf = (
  limits: UsageLimitCell[],
  cells: UsageTokenCell[],
  hours: UsageHourCell[],
  prices: PriceTable,
): WrappedLimits | undefined => {
  const claudeReached = limits
    .filter((c) => c.harness === "claude-code")
    .reduce((a, c) => a + c.reached, 0);
  const readings = limits.filter(
    (cell) =>
      cell.harness === "codex" &&
      cell.windowMinutes === WEEK_MINUTES &&
      cell.resetsAt !== undefined,
  );
  // `unsure`: the highest reset-day peak that could be this window's.
  const weeks = new Map<number, { peakPct: number; usd: number; exact: boolean; unsure: number }>();
  // Readings of one window can name its reset seconds apart, and so can a window and the next.
  const near = (at: number) => [...weeks.keys()].find((key) => Math.abs(key - at) < 3600);
  const resetOf = (cell: UsageLimitCell) => near(cell.resetsAt!) ?? cell.resetsAt!;
  const weekNear = (at: number) => {
    const key = near(at);
    return key === undefined ? undefined : weeks.get(key);
  };
  for (const cell of readings)
    if (near(cell.resetsAt!) === undefined)
      weeks.set(cell.resetsAt!, { peakPct: 0, usd: 0, exact: true, unsure: 0 });
  const usdOn = new Map<Day, number>();
  for (const cell of cells)
    if (cell.harness === "codex") add(usdOn, cell.day, cellUsd(cell, prices) ?? 0);
  const requestsAt = new Map<string, number>();
  for (const cell of hours)
    if (cell.harness === "codex") add(requestsAt, `${cell.day} ${cell.hour}`, cell.requests);
  for (const cell of readings) {
    const resetsAt = resetOf(cell);
    const week = weeks.get(resetsAt)!;
    const usd = usdOn.get(cell.day) ?? 0;
    const latest = cell.usedPercent ?? 0;
    const peak = cell.peakUsedPercent ?? latest;
    const dayStart = Date.parse(`${cell.day}T00:00:00Z`) / 1000;
    const started = resetsAt - WEEK_MINUTES * 60;
    // Where the old window ended to the second; the hour counters can't split the hour it fell in.
    const ended = cell.resetsAt! - WEEK_MINUTES * 60;
    if (ended <= dayStart || ended >= dayStart + 86_400) {
      week.peakPct = Math.max(week.peakPct, peak);
      // A request can leave no reading, so one past this window's end may be the next window's.
      let past = 0;
      for (let hour = 0; hour < 24; hour += 1) {
        if (dayStart + (hour + 1) * 3600 > cell.resetsAt!) {
          past += requestsAt.get(`${cell.day} ${hour}`) ?? 0;
        }
      }
      if (!past) week.usd += usd;
      else {
        week.exact = false;
        const next = weekNear(resetsAt + WEEK_MINUTES * 60);
        if (next) next.exact = false;
      }
      continue;
    }
    week.peakPct = Math.max(week.peakPct, latest);
    const before = weekNear(started);
    // The latest reading is the new window's; the peak, even when it equals it, may be the old one's.
    if (peak > latest) week.unsure = Math.max(week.unsure, peak);
    if (before) before.unsure = Math.max(before.unsure, peak);
    let earlier = 0;
    let after = 0;
    for (let hour = 0; hour < 24; hour += 1) {
      const requests = requestsAt.get(`${cell.day} ${hour}`) ?? 0;
      const from = dayStart + hour * 3600;
      if (from + 3600 > ended) after += requests;
      if (from < ended) earlier += requests;
    }
    if (earlier && !after) {
      if (before) before.usd += usd;
    } else if (after && !earlier) {
      week.usd += usd;
    } else {
      week.exact = false;
      if (before) before.exact = false;
    }
  }
  const sure = [...weeks].filter(([, week]) => week.peakPct >= week.unsure);
  if (sure.filter(([, week]) => week.peakPct > 0).length < LIMIT_WEEKS) return undefined;
  const perWeek = sure
    .sort(([a], [b]) => a - b)
    .map(([resetsAt, week]) => ({
      resetsAt,
      peakPct: Math.min(100, week.peakPct),
      usd: round(week.usd, 2),
      exact: week.exact,
    }));
  // A window used under 10% says little about what 1% holds.
  const counted = perWeek.filter((w) => w.peakPct >= 10 && w.exact);
  const pctSum = counted.reduce((a, w) => a + w.peakPct, 0);
  const usdPer1Pct = pctSum ? counted.reduce((a, w) => a + w.usd, 0) / pctSum : 0;
  // No priced spend in a well-used window: there is no price per 1% to show.
  if (!usdPer1Pct) return undefined;
  return {
    harness: "codex",
    weeks: perWeek.length,
    maxedWeeks: perWeek.filter((w) => w.peakPct >= 100).length,
    usdPer1Pct: round(usdPer1Pct, 2),
    usdFullWeek: Math.round(usdPer1Pct * 100),
    claudeReached,
    perWeek: perWeek.map(({ resetsAt, peakPct, usd }) => ({ resetsAt, peakPct, usd })),
  };
};

/** What every part of wrappedData reads. */
interface WrappedState {
  report: Report;
  options: WrappedOptions;
  tokenCells: UsageTokenCell[];
  sessionCells: UsageSessionCell[];
  prices: PriceTable;
  /** Every harness with usage, sorted. */
  harnessIds: string[];
  /** The sheets of harnesses with any session. */
  live: Sheet[];
  /** The token counters summed over every cell. */
  sum: WrappedTokens;
}

const sessionsOf = (cells: UsageSessionCell[], thread: "main" | "subagent") =>
  cells.filter((c) => c.thread === thread).reduce((a, c) => a + c.sessions, 0);

const windowOf = ({
  report,
  tokenCells,
  sessionCells,
  harnessIds,
}: WrappedState): WrappedWindow => {
  const allDays = [...tokenCells, ...sessionCells].map((c) => c.day).sort();
  const perHarness: WrappedWindow["perHarness"] = {};
  for (const harness of harnessIds) {
    const days = [...tokenCells, ...sessionCells]
      .filter((c) => c.harness === harness)
      .map((c) => c.day)
      .sort();
    perHarness[harness] = { firstDay: days[0]!, lastDay: days.at(-1)! };
  }
  return {
    report: report.window,
    perHarness,
    firstDay: allDays[0]!,
    lastDay: allDays.at(-1)!,
    days: daysBetween(allDays[0]!, allDays.at(-1)!),
    activeDays: new Set(allDays).size,
    requestedDays: report.config.window,
    ...(report.config.usageWindow === undefined ? {} : { usageDays: report.config.usageWindow }),
  };
};

const totalsOf = ({ sessionCells, sum }: WrappedState): WrappedData["totals"] => {
  const main = sessionsOf(sessionCells, "main");
  const subagent = sessionsOf(sessionCells, "subagent");
  return {
    ...sum,
    sessions: { main, subagent, all: main + subagent },
    compactions: sessionCells.reduce((a, c) => a + c.compactions, 0),
    manualCompactions: sessionCells.reduce((a, c) => a + c.manualCompactions, 0),
    sessionsCompacted: sessionCells
      .filter((c) => c.thread === "main")
      .reduce((a, c) => a + c.compacted, 0),
  };
};

/** Each model's tokens and dollars, the most tokens first, and the dollars of them all. */
const modelsOf = ({ tokenCells, prices, sum }: WrappedState) => {
  const models: WrappedModel[] = [];
  const unpricedModels: string[] = [];
  let usd = 0;
  let unpricedTokens = 0;
  for (const [model, cells] of groupBy(tokenCells, (c) => c.model)) {
    const own = sumTokens(cells);
    const priced = prices.models[model] !== undefined;
    const modelUsd = priced
      ? round(
          cells.reduce((a, c) => a + cellUsd(c, prices)!, 0),
          2,
        )
      : undefined;
    if (modelUsd === undefined) {
      unpricedTokens += own.tokens;
      unpricedModels.push(model);
    } else {
      usd += modelUsd;
      unpricedTokens += own.unsplit;
    }
    models.push({
      model,
      harnesses: [...new Set(cells.map((c) => c.harness))].sort(),
      tokens: own.tokens,
      share: share(own.tokens, sum.tokens),
      requests: own.requests,
      split: {
        input: own.input,
        output: own.output,
        cacheRead: own.cacheRead,
        cacheWrite: own.cacheWrite,
        cacheWrite5m: own.cacheWrite5m,
        cacheWrite1h: own.cacheWrite1h,
      },
      priced,
      ...(modelUsd === undefined ? {} : { usd: modelUsd }),
    });
  }
  models.sort((a, b) => b.tokens - a.tokens);
  const dollars: WrappedData["dollars"] = {
    usd: round(usd, 2),
    pricedTokens: sum.tokens - unpricedTokens,
    unpricedTokens,
    unpricedModels: unpricedModels.sort(),
    prices,
    caveats: CAVEATS,
  };
  return { models, dollars };
};

const harnessesOf = ({
  tokenCells,
  sessionCells,
  prices,
  harnessIds,
  sum,
}: WrappedState): WrappedHarness[] =>
  harnessIds
    .map((harness) => {
      const cells = tokenCells.filter((c) => c.harness === harness);
      const sessions = sessionCells.filter((c) => c.harness === harness);
      const tokens = cells.reduce((a, c) => a + totalOf(c), 0);
      return {
        harness,
        tokens,
        share: share(tokens, sum.tokens),
        sessions: sessionsOf(sessions, "main"),
        subagentSessions: sessionsOf(sessions, "subagent"),
        compactions: sessions.reduce((a, c) => a + c.compactions, 0),
        usd: round(
          cells.reduce((a, c) => a + (cellUsd(c, prices) ?? 0), 0),
          2,
        ),
      };
    })
    .sort((a, b) => b.tokens - a.tokens);

/** Each day's tokens and sessions, the busiest days, and each day's top harnesses and models. */
const daysOf = ({ tokenCells, sessionCells }: WrappedState) => {
  const days = new Map<Day, WrappedDay>();
  const dayOf = (day: Day) => {
    let entry = days.get(day);
    if (!entry) {
      entry = { day, tokens: 0, sessions: 0, subagentSessions: 0, requests: 0 };
      days.set(day, entry);
    }
    return entry;
  };
  const mix = new Map<Day, { h: Map<string, number>; m: Map<string, number> }>();
  for (const cell of tokenCells) {
    const entry = dayOf(cell.day);
    const tokens = totalOf(cell);
    entry.tokens += tokens;
    entry.requests += cell.requests;
    let split = mix.get(cell.day);
    if (!split) {
      split = { h: new Map(), m: new Map() };
      mix.set(cell.day, split);
    }
    add(split.h, cell.harness, tokens);
    add(split.m, cell.model, tokens);
  }
  for (const cell of sessionCells) {
    const entry = dayOf(cell.day);
    if (cell.thread === "main") entry.sessions += cell.sessions;
    else entry.subagentSessions += cell.sessions;
  }
  const perDay = [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
  const most = (key: "tokens" | "sessions") =>
    perDay.reduce((best, day) => (day[key] > best[key] ? day : best));
  const top2 = (map: Map<string, number>) => [...map].sort((a, b) => b[1] - a[1]).slice(0, 2);
  const dayMix: Record<Day, WrappedDayMix> = {};
  for (const day of perDay) {
    const split = mix.get(day.day);
    if (split) dayMix[day.day] = { h: top2(split.h), m: top2(split.m) };
  }
  return { perDay, busiestDay: { byTokens: most("tokens"), bySessions: most("sessions") }, dayMix };
};

/** The projects with the most tokens, and how many projects have any. */
const projectsOf = ({ options, tokenCells, sessionCells, sum }: WrappedState) => {
  const projectTokens = new Map<string, number>();
  const projectSessions = new Map<string, number>();
  const projectCompactions = new Map<string, number>();
  for (const cell of tokenCells) add(projectTokens, projectOf(cell.project), totalOf(cell));
  for (const cell of sessionCells) {
    const project = projectOf(cell.project);
    if (cell.thread === "main") add(projectSessions, project, cell.sessions);
    add(projectCompactions, project, cell.compactions);
  }
  const projects: WrappedProject[] = [...projectTokens]
    .sort((a, b) => b[1] - a[1])
    .slice(0, PROJECTS)
    .map(([project, tokens]) => {
      const known =
        options.isPublic && (project === NO_REPOSITORY ? false : options.isPublic(project));
      return {
        project,
        ...(known === undefined ? {} : { public: known }),
        tokens,
        share: share(tokens, sum.tokens),
        sessions: projectSessions.get(project) ?? 0,
        compactions: projectCompactions.get(project) ?? 0,
      };
    });
  return { projects, projectCount: projectTokens.size };
};

const skillsOf = ({ live }: WrappedState): WrappedSkill[] =>
  live
    .flatMap((sheet) =>
      sheet.lines
        .filter((line) => line.ref.kind === "skill")
        .map((line) => ({
          name: line.ref.name,
          harness: sheet.harness,
          ...(line.pack === undefined ? {} : { pack: line.pack }),
          installed: line.scope !== undefined,
          ...(line.managedBy === undefined ? {} : { managedBy: line.managedBy }),
          tokens: line.tokens.value,
          tokensBasis: line.tokens.basis,
          uses: line.use.byModel + line.use.byUser,
          byModel: line.use.byModel,
          byUser: line.use.byUser,
          ...(line.use.lastUsed === undefined ? {} : { lastUsed: line.use.lastUsed }),
          sessionsExposed: line.exposure.sessions,
          exposureShare: line.exposure.share,
        })),
    )
    .sort((a, b) => b.uses - a.uses || b.tokens - a.tokens);

/** The fixes summary.ts lists, each item counted once, priced at the cache-read rate. */
const doctorOf = (
  { report, tokenCells, prices, live }: WrappedState,
  harnesses: WrappedHarness[],
): WrappedDoctor => {
  const mainRequests = new Map<string, number>();
  const readUsd = new Map<string, number>();
  const readTokens = new Map<string, number>();
  for (const cell of tokenCells) {
    if (cell.thread === "main") add(mainRequests, cell.harness, cell.requests);
    const price = prices.models[cell.model];
    if (price) {
      add(readUsd, cell.harness, cell.cacheRead * price.cacheRead);
      add(readTokens, cell.harness, cell.cacheRead);
    }
  }
  const perHarnessDoctor: WrappedDoctorHarness[] = live.map((sheet) => {
    const harness = sheet.harness;
    const found = report.findings.filter((finding) => concerns(finding, sheet));
    const fix = found.filter((finding) => fixesFor(finding, harness).length);
    const ask = found
      .filter((finding) => !fixesFor(finding, harness).length)
      .map((finding) =>
        finding.rule === "expensive-description" ? { ...finding, savesTokens: undefined } : finding,
      );
    const rows = groupBy(fix, (finding) =>
      finding.rule === "dead-pack" ? "dead-skill" : finding.rule,
    );
    const hides = [...(rows.get("dead-skill") ?? []), ...(rows.get("manual-only") ?? [])].flatMap(
      (finding) => fixesFor(finding, harness),
    );
    const descriptions = rows.get("expensive-description");
    if (descriptions) {
      rows.set("expensive-description", survivingDescriptions(descriptions, hides, sheet));
    }
    const breakdown = [...rows]
      .map(([rule, findings]) => {
        const { count, saves } = tally(findings, sheet);
        return { rule, items: count, tokens: saves };
      })
      .filter((row) => row.tokens > 0 || (row.rule === "expensive-description" && row.items > 0))
      .sort((a, b) => b.tokens - a.tokens);
    const applicable = [...rows.values()].flat();
    const applied = unionSavings(applicable, sheet);
    const all = unionSavings([...applicable, ...ask], sheet);
    const contextWindow = sheet.contextWindow ?? BASE;
    const read = readTokens.get(harness) ?? 0;
    const price = read ? (readUsd.get(harness) ?? 0) / read : 0;
    const sessions = harnesses.find((h) => h.harness === harness)?.sessions ?? 0;
    const requests = mainRequests.get(harness) ?? 0;
    const startsWith = sheet.fixedTokens?.value;
    const dollars = (tokens: number, times: number) => round((tokens * times * price) / 1e6, 2);
    return {
      harness,
      ...(startsWith === undefined
        ? {}
        : { startsWith, startsWithPct200k: round((startsWith / BASE) * 100, 1) }),
      contextWindow,
      breakdown,
      applyFixes: { ...saving(applied), pctOwnWindow: pct(applied.tokensPerChat, contextWindow) },
      needsYourOk: saving(unionSavings(ask, sheet)),
      all: saving(all),
      mainSessions: sessions,
      mainRequests: requests,
      cacheReadUsdPerMTok: round(price, 4),
      usd: {
        applyFixes: dollars(applied.tokensPerChat, sessions),
        all: dollars(all.tokensPerChat, sessions),
        applyFixesPerRequest: dollars(applied.tokensPerChat, requests),
        allPerRequest: dollars(all.tokensPerChat, requests),
      },
    };
  });
  const totalUsd = (key: keyof WrappedDoctorHarness["usd"]) =>
    round(
      perHarnessDoctor.reduce((a, h) => a + h.usd[key], 0),
      2,
    );
  return {
    perHarness: perHarnessDoctor,
    total: {
      applyFixes: totalUsd("applyFixes"),
      all: totalUsd("all"),
      applyFixesPerRequest: totalUsd("applyFixesPerRequest"),
      allPerRequest: totalUsd("allPerRequest"),
    },
    settingsFixes: report.findings
      .filter((finding) => SETTINGS.has(finding.rule) || finding.rule === "invisible-skill")
      .flatMap((finding) =>
        [...new Set(finding.where.map((where) => where.harness))].flatMap((harness) => {
          const machines = new Set(
            finding.where
              .filter((where) => where.harness === harness)
              .map((where) => where.machine),
          );
          const set = fixesFor(finding, harness)
            .filter(
              (fix) =>
                fix.action === "set" && (fix.machine === undefined || machines.has(fix.machine)),
            )
            .flatMap((fix) => (fix.set ? [fix.set] : []));
          return set.length
            ? [{ rule: finding.rule, harness, evidence: finding.evidence, set }]
            : [];
        }),
      ),
  };
};

/** Per harness, never summed across harnesses. */
const derivedOf = (
  { report }: WrappedState,
  doctor: WrappedDoctor,
  skills: WrappedSkill[],
  harnesses: WrappedHarness[],
): WrappedDerived => {
  const derivedHarness: Record<string, WrappedDerivedHarness> = {};
  for (const doc of doctor.perHarness) {
    const own = skills.filter((skill) => skill.harness === doc.harness && skill.installed);
    const never = own.filter((skill) => skill.uses === 0);
    const threshold = median(own.map((skill) => skill.tokens));
    const heavy = never
      .filter((skill) => skill.tokens > threshold)
      .sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name));
    const dead = doc.breakdown.find((row) => row.rule === "dead-skill") ?? { items: 0, tokens: 0 };
    const trim = doc.breakdown.find((row) => row.rule === "expensive-description");
    const tokensOf = (list: WrappedSkill[]) => list.reduce((a, skill) => a + skill.tokens, 0);
    // the hosts that run the harness, as the rules read them; an idle host has nothing to measure
    const rows = report.coverage.filter((row) => row.harness === doc.harness);
    const active = rows.filter((row) => row.installed || row.sessions > 0);
    const hosts = active.length ? active : rows;
    derivedHarness[doc.harness] = {
      installed: own.length,
      neverUsed: { count: never.length, tokensPerChat: tokensOf(never) },
      heavyThreshold: threshold,
      heavyUnused: {
        count: heavy.length,
        tokensPerChat: tokensOf(heavy),
        top: heavy.slice(0, TOP).map(({ name, tokens }) => ({ name, tokens })),
      },
      topUsedSkills: [...own]
        .sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name))
        .slice(0, TOP)
        .map(({ name, uses, tokens }) => ({ name, uses, tokens })),
      // every one of them has to record both kinds of call, as the dead-skill rule asks
      usesMeasured:
        hosts.length > 0 &&
        hosts.every((row) => row.signals.modelUse !== "none" && row.signals.userUse !== "none"),
      contextBack: {
        tokensPerChat: doc.applyFixes.tokensPerChat,
        pct200k: doc.applyFixes.pct200k,
        items: doc.applyFixes.items,
        removeUnused: { items: dead.items, tokens: dead.tokens },
        trimDescriptions: { items: trim?.items ?? 0, tokens: trim?.tokens ?? 0 },
        withYourOk: { tokensPerChat: doc.all.tokensPerChat, pct200k: doc.all.pct200k },
        contextWindow: doc.contextWindow,
        ...(doc.startsWith === undefined ? {} : { startsWith: doc.startsWith }),
        mainRequests: doc.mainRequests,
        perRequestTokens: doc.applyFixes.tokensPerChat * doc.mainRequests,
        perRequestUsd: doc.usd.applyFixesPerRequest,
        withYourOkPerRequestTokens: doc.all.tokensPerChat * doc.mainRequests,
        withYourOkPerRequestUsd: doc.usd.allPerRequest,
      },
    };
  }
  const tokensByHarness = (harness: string) =>
    harnesses.find((h) => h.harness === harness)?.tokens ?? 0;
  const headlineHarness = Object.keys(derivedHarness).reduce<string | undefined>(
    (best, harness) =>
      best === undefined || tokensByHarness(harness) > tokensByHarness(best) ? harness : best,
    undefined,
  );
  return {
    ...(headlineHarness === undefined ? {} : { headlineHarness }),
    perHarness: derivedHarness,
  };
};

/**
 * The data loadsheet Wrapped reads, from a Report's usage, sheets and findings. Undefined when the
 * Report has no token usage, as a pack or a shared Report has none.
 */
export const wrappedData = (
  report: Report,
  options: WrappedOptions = {},
): WrappedData | undefined => {
  const tokenCells = report.usage?.tokens ?? [];
  const sum = sumTokens(tokenCells);
  // rows that add up to no tokens have nothing to tell; the page shows its empty state
  if (!sum.tokens) return undefined;
  const sessionCells: UsageSessionCell[] = report.usage?.sessions ?? [];
  const state: WrappedState = {
    report,
    options,
    tokenCells,
    sessionCells,
    prices: options.prices ?? PRICES,
    harnessIds: [...new Set([...tokenCells, ...sessionCells].map((c) => c.harness))].sort(),
    live: report.sheet.filter((sheet) => sheet.sessions > 0),
    sum,
  };
  const { models, dollars } = modelsOf(state);
  const harnesses = harnessesOf(state);
  const skills = skillsOf(state);
  const doctor = doctorOf(state, harnesses);
  const { projects, projectCount } = projectsOf(state);
  const rhythm = rhythmOf(report, options.timeZone);
  const agentTime = agentTimeOf(tokenCells);
  const limits = limitsOf(
    report.usage?.limits ?? [],
    tokenCells,
    report.usage?.hours ?? [],
    state.prices,
  );
  const together = togetherOf(report, options.timeZone);
  const turnLengths = turnLengthsOf(report.usage?.turns ?? []);
  const tone = toneOf(report.usage?.turns ?? [], sessionCells);
  return {
    schema: "loadsheet-wrapped/1",
    generatedAt: report.generatedAt,
    tool: report.tool,
    window: windowOf(state),
    totals: totalsOf(state),
    dollars,
    ...daysOf(state),
    projects,
    projectCount,
    models,
    harnesses,
    skills,
    doctor,
    derived: derivedOf(state, doctor, skills, harnesses),
    ...(rhythm ? { rhythm } : {}),
    ...(agentTime ? { agentTime } : {}),
    ...(together ? { together } : {}),
    ...(turnLengths ? { turnLengths } : {}),
    ...(limits ? { limits } : {}),
    ...(tone ? { tone } : {}),
    ...(options.icons ? { icons: options.icons } : {}),
    ...(options.favicons ? { favicons: options.favicons } : {}),
  };
};

/** What a shared card calls a project that is not known to be public. */
export const PRIVATE_PROJECT = "private project";

/**
 * Wrapped data to share outside the machine: every project not known to be public renamed
 * `private project`, wherever its name appears, and only public projects' favicons kept.
 */
export const shareableWrapped = (data: WrappedData): WrappedData => {
  const hidden = data.projects
    .filter((project) => project.public !== true && project.project !== NO_REPOSITORY)
    .map((project) => project.project)
    .sort((a, b) => b.length - a.length);
  const shown = new Set(data.projects.filter((p) => p.public === true).map((p) => p.project));
  const copy: WrappedData = {
    ...data,
    projects: data.projects.map((project) =>
      project.public === true || project.project === NO_REPOSITORY
        ? project
        : { ...project, project: PRIVATE_PROJECT },
    ),
    ...(data.favicons
      ? {
          favicons: Object.fromEntries(
            Object.entries(data.favicons).filter(([project]) => shown.has(project)),
          ),
        }
      : {}),
  };
  let json = JSON.stringify(copy);
  for (const name of hidden) json = json.split(name).join(PRIVATE_PROJECT);
  return JSON.parse(json) as WrappedData;
};

/** One fix the Wrapped doctor lists, with the tokens per chat it saves when it saves any. */
export interface WrappedFix {
  kind: "hide-unused" | "shorten-descriptions" | "hide-manual-only" | "fit-list" | "keep-year";
  count?: number;
  saves?: number;
}

/** The headline harness's fixes, the biggest saving first, then its settings. */
export const wrappedFixes = (
  data: WrappedData,
  harness = data.derived.headlineHarness,
): WrappedFix[] => {
  const back = harness ? data.derived.perHarness[harness]?.contextBack : undefined;
  if (!harness || !back) return [];
  const rows: WrappedFix[] = [];
  const remove = back.removeUnused;
  const trim = back.trimDescriptions;
  const manual = data.doctor.perHarness
    .find((doc) => doc.harness === harness)
    ?.breakdown.find((row) => row.rule === "manual-only");
  if (remove.items) rows.push({ kind: "hide-unused", count: remove.items, saves: remove.tokens });
  if (trim.items)
    rows.push({
      kind: "shorten-descriptions",
      count: trim.items,
      ...(trim.tokens > 0 ? { saves: trim.tokens } : {}),
    });
  if (manual?.items)
    rows.push({ kind: "hide-manual-only", count: manual.items, saves: manual.tokens });
  rows.sort((a, b) => (b.saves ?? 0) - (a.saves ?? 0));
  const settings = data.doctor.settingsFixes.filter((fix) => fix.harness === harness);
  const invisible = settings.filter((fix) => fix.rule === "invisible-skill").length;
  if (invisible) rows.push({ kind: "fit-list", count: invisible });
  if (settings.some((fix) => fix.rule === "short-history")) rows.push({ kind: "keep-year" });
  return rows;
};

/** Tokens as the Wrapped page writes them: `6.7k`, `1.2M`, `120B`. */
const short = (n: number) =>
  n >= 1e9
    ? `${(n / 1e9).toFixed(n >= 1e11 ? 0 : 1).replace(/\.0$/u, "")}B`
    : n >= 1e6
      ? `${(n / 1e6).toFixed(1).replace(/\.0$/u, "")}M`
      : n >= 1000
        ? `${(n / 1000).toFixed(n >= 1e5 ? 0 : 1).replace(/\.0$/u, "")}k`
        : String(Math.round(n));

const FIX_TITLE: Record<WrappedFix["kind"], (count: number) => string> = {
  "hide-unused": (n) => `Hide ${n} unused skills`,
  "shorten-descriptions": (n) => `Shorten ${n} long descriptions`,
  "hide-manual-only": (n) => `Hide ${n} manual-only skills from the model`,
  "fit-list": (n) => `Fit ${n} skills cut from the list`,
  "keep-year": () => "Keep chats for a year",
};

/** The prompt the doctor's button copies: one line per fix, for the person's agent to apply. */
export const fixPrompt = (data: WrappedData, harness = data.derived.headlineHarness): string =>
  [
    `Apply these loadsheet fixes to my ${harnessName(harness ?? "")} setup. Run \`npx loadsheet --json\` to get the exact edits.`,
    ...wrappedFixes(data, harness).map(
      (fix) =>
        `- ${FIX_TITLE[fix.kind](fix.count ?? 0)}${fix.saves ? ` (saves ${short(fix.saves)} tokens per chat)` : ""}`,
    ),
  ].join("\n");
