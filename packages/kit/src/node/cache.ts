// The scan cache: the only thing loadsheet writes. Per transcript file it keeps where reading
// stopped and the counters the committed lines gave, so a warm run reads only new bytes. Of the
// transcript's text it holds only thread titles and subagent types; no session id but hashed, no
// file name or path:
// files are keyed by a salted hash.
//
// On disk every string is an index into one table per cache file, and counters are flat tuples
// grouped by day, harness and entrypoint, because thousands of transcripts repeat the same names.
import { createHash, randomBytes } from "node:crypto";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TURN_LENGTH_SECONDS } from "@loadsheet/schema";
import type { Cell, Day, Thread } from "@loadsheet/schema";
import type { Tally, TranscriptFormat } from "../index.ts";
import { Accumulator, SPEND_FIELDS } from "../sum.ts";
import type { ParentContext, ReadPosition } from "./reader.ts";

/** The layout of a cache file; a change here starts every cache cold. */
const CACHE_LAYOUT = 17;

/** What the cache keeps for one transcript file. */
export interface CachedFile {
  /** The file's size, mtime and ctime when it was read, to skip a file that has not changed. */
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  /** Whether it has an unterminated line or provisional facts to recompute. */
  readonly hasTail: boolean;
  /** Where reading stopped, after the last complete line. */
  readonly position: ReadPosition;
  /** The counters of the lines before `position`. */
  readonly tally: Tally;
}

/** One harness's cache: its files by key, valid for one tool version and transcript format. */
export interface HarnessCache {
  /** Hashes a transcript's absolute path into its key. */
  key(path: string): string;
  get(key: string): CachedFile | undefined;
  getParent(key: string): ParentContext | undefined;
  /**
   * The sum of `files`' tallies, as `sumTallies(tallies, window, usageWindow)` gives it. Those
   * `get` returned are summed as the cache file holds them, without building their Tally.
   */
  sum(
    files: Iterable<CachedFile>,
    window: readonly [Day, Day] | false,
    usageWindow?: readonly [Day, Day],
  ): Tally;
  /**
   * Writes `files` as the whole cache, atomically; files it leaves out are forgotten. Writes
   * nothing when the file tallies and parent contexts are unchanged.
   */
  save(
    files: ReadonlyMap<string, CachedFile>,
    parents?: ReadonlyMap<string, ParentContext>,
  ): Promise<void>;
}

/** Where the cache lives by default: `$XDG_CACHE_HOME/loadsheet`, else `~/.cache/loadsheet`. */
export const defaultCacheDir = (place: {
  home: string;
  env: Readonly<Record<string, string | undefined>>;
}): string => join(place.env.XDG_CACHE_HOME || join(place.home, ".cache"), "loadsheet");

const sha256 = (text: string | Uint8Array) => createHash("sha256").update(text).digest("hex");

// A cache file is `{"layout":9,"sum":"<sha256 of the document's text>","doc":<document>}`, so one
// cut short or changed by anything else opens empty, and checking it hashes the bytes as read.
const HEAD = `{"layout":${CACHE_LAYOUT},"sum":"`;
const DOC = '","doc":';
const HEAD_BYTES = Buffer.from(HEAD);
const DOC_BYTES = Buffer.from(DOC);
const SUM_LENGTH = 64;
const DOC_AT = HEAD.length + SUM_LENGTH + DOC.length;

const storedText = (document: string) => `${HEAD}${sha256(document)}${DOC}${document}}`;

/** The document a cache file holds, or undefined when its layout or sum is not this one's. */
const storedDocument = (bytes: Buffer): unknown => {
  if (
    bytes.length <= DOC_AT ||
    !bytes.subarray(0, HEAD.length).equals(HEAD_BYTES) ||
    !bytes.subarray(DOC_AT - DOC.length, DOC_AT).equals(DOC_BYTES) ||
    bytes[bytes.length - 1] !== 0x7d
  ) {
    return undefined;
  }
  const document = bytes.subarray(DOC_AT, -1);
  if (sha256(document) !== bytes.toString("latin1", HEAD.length, HEAD.length + SUM_LENGTH)) {
    return undefined;
  }
  return JSON.parse(document.toString("utf8")) as unknown;
};

/** Changes with the transcript format, so a new format starts cold. */
const formatFingerprint = (format: TranscriptFormat<unknown>) => {
  const skip = (format as { skip?: unknown }).skip;
  return sha256(
    JSON.stringify([
      format.markers,
      format.initial(),
      format.parse.toString(),
      typeof skip === "function" ? skip.toString() : null,
      format.parent?.markers,
      format.parent?.path.toString(),
      format.parent?.collect.toString(),
      ...(format.provisional ? [format.provisional.toString()] : []),
    ]),
  );
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isCount = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

/** A `YYYY-MM-DD` calendar day, which the window filter compares as a string. */
const isDay = (text: string) => {
  if (!DAY.test(text)) return false;
  const time = Date.parse(`${text}T00:00:00Z`);
  return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === text;
};

/** Thrown while decoding a malformed entry, which then opens as a miss. */
class Malformed extends Error {}

/** A cache file's strings, each stored once and referred to by index. */
class StringTable {
  readonly strings: string[] = [];
  readonly #index = new Map<string, number>();

  ref(text: string): number {
    let index = this.#index.get(text);
    if (index === undefined) {
      index = this.strings.push(text) - 1;
      this.#index.set(text, index);
    }
    return index;
  }
}

/** Reads encoded counters and string references, throwing Malformed on anything else. */
class Decoder {
  readonly strings: readonly string[];
  /** Per string: 0 not checked yet, 1 a day, -1 not one. */
  readonly #days: Int8Array;

  constructor(strings: readonly string[]) {
    this.strings = strings;
    this.#days = new Int8Array(strings.length);
  }

  isRef(value: unknown): value is number {
    return (
      Number.isInteger(value) && (value as number) >= 0 && (value as number) < this.strings.length
    );
  }

  text(value: unknown): string {
    if (!this.isRef(value)) throw new Malformed();
    return this.strings[value]!;
  }

  /** A `YYYY-MM-DD` calendar day, which the window filter compares as a string. */
  day(value: unknown): string {
    const text = this.text(value);
    const index = value as number;
    if (this.#days[index] === 0) this.#days[index] = isDay(text) ? 1 : -1;
    if (this.#days[index] === -1) throw new Malformed();
    return text;
  }

  /** A usage cell's thread, `main` or `subagent`. */
  thread(value: unknown): Thread {
    const text = this.text(value);
    if (text !== "main" && text !== "subagent") throw new Malformed();
    return text;
  }

  count(value: unknown): number {
    if (!isCount(value)) throw new Malformed();
    return value;
  }

  /** A limit reading's value: a finite number of at least 0, or -1 for none. */
  gauge(value: unknown): number {
    if (value !== -1 && !(typeof value === "number" && Number.isFinite(value) && value >= 0)) {
      throw new Malformed();
    }
    return value;
  }

  /** `value` as an array whose length is a multiple of `stride`. */
  tuples(value: unknown, stride: number): unknown[] {
    if (!Array.isArray(value) || value.length % stride !== 0) throw new Malformed();
    return value;
  }
}

// The adapter's state is any JSON value, opaque to kit. Encoded, each JSON type stands for
// another so no tags are needed: a string is its table index, a number its decimal string, an
// object a flat [key, value, ...] array with keys as indices, and an array `{ a: items }`. true,
// false and null stay as they are.

const isJsonMember = (value: unknown) =>
  value !== undefined && typeof value !== "function" && typeof value !== "symbol";

const encodeValue = (value: unknown, table: StringTable): unknown => {
  if (typeof value === "string") return table.ref(value);
  if (typeof value === "number") return Number.isFinite(value) ? String(value) : null;
  if (typeof value === "boolean" || value === null) return value;
  if (Array.isArray(value)) {
    return { a: value.map((item) => (isJsonMember(item) ? encodeValue(item, table) : null)) };
  }
  if (typeof value === "object") {
    const flat: unknown[] = [];
    for (const [key, item] of Object.entries(value)) {
      if (isJsonMember(item)) flat.push(table.ref(key), encodeValue(item, table));
    }
    return flat;
  }
  return null;
};

const checkValue = (raw: unknown, decoder: Decoder): void => {
  if (typeof raw === "number") {
    decoder.text(raw);
  } else if (typeof raw === "string") {
    const number = Number(raw);
    if (!Number.isFinite(number) || String(number) !== raw) throw new Malformed();
  } else if (Array.isArray(raw)) {
    decoder.tuples(raw, 2);
    for (let index = 0; index < raw.length; index += 2) {
      decoder.text(raw[index]);
      checkValue(raw[index + 1], decoder);
    }
  } else if (isRecord(raw)) {
    if (!Array.isArray(raw.a) || Object.keys(raw).length !== 1) throw new Malformed();
    for (const item of raw.a) checkValue(item, decoder);
  } else if (typeof raw !== "boolean" && raw !== null) {
    throw new Malformed();
  }
};

/** Decodes a value `checkValue` accepted. */
const decodeValue = (raw: unknown, strings: readonly string[]): unknown => {
  if (typeof raw === "number") return strings[raw];
  if (typeof raw === "string") return Number(raw);
  if (Array.isArray(raw)) {
    const entries: [string, unknown][] = [];
    for (let index = 0; index < raw.length; index += 2) {
      entries.push([strings[raw[index] as number]!, decodeValue(raw[index + 1], strings)]);
    }
    // fromEntries defines own properties, so a "__proto__" key stays data.
    return Object.fromEntries(entries);
  }
  if (isRecord(raw)) return (raw.a as unknown[]).map((item) => decodeValue(item, strings));
  return raw;
};

/** An encoded value moved from one table to another, without decoding it. */
const retable = (raw: unknown, from: readonly string[], to: StringTable): unknown => {
  if (typeof raw === "number") return to.ref(from[raw]!);
  if (Array.isArray(raw)) return raw.map((item) => retable(item, from, to));
  if (isRecord(raw)) return { a: (raw.a as unknown[]).map((item) => retable(item, from, to)) };
  return raw;
};

// A Tally encodes as [sessions, cells, versions, windows, usageSessions, usageTokens, usageTurns,
// usageHours, usageTools, usageLimits, usageThreads, titles, usageSkills, listedSkills, activity,
// agents, spend, firsts, wakes, openers]:
//   sessions:      day, harness, via, sessions, fixedTokens, measured, ...
//   cells:         day, harness, via, [item, sessions, bare, chars, byModel, byUser, ...], ...
//   versions:      harness, day, version, ...
//   windows:       harness, day, tokens, ...
//   usageSessions: day, harness, via, project, thread, sessions, compacted, compactions,
//                  manualCompactions, spoke, yelled, ...
//   usageTokens:   day, harness, via, project, thread, model, requests, input, output, reasoning,
//                  cacheRead, cacheWrite, cacheWrite5m, cacheWrite1h, cacheRewrite,
//                  activeSeconds, ...
//                  (no `unsplit`: only session stores count it, and they are never cached)
//   usageTurns:    day, harness, via, project, thread, turns, interrupted, timed, durationMs,
//                  toolCalls, withSubagents, spoke, yelled, shouted, swore, thanked, then `longer`'s
//                  entries, all 0 when it is absent, ...
//   usageHours:    day, harness, thread, hour, requests, turns, activeSeconds, ...
//   usageTools:    day, harness, thread, tool, calls, unattributedMcp, ...
//   usageLimits:   day, harness, windowMinutes, reached, usedPercent, at, resetsAt,
//                  peakUsedPercent, ... with -1 for a reading's value that is absent
//   usageThreads:  day, harness, via, project, id, requests, tokens, ...
//   titles:        harness, id, title, ...
//   usageSkills:   day, harness, via, project, thread, item, calls, ...
//   listedSkills:  day, item, ...
//   activity:      harness, id, via, agent ("" for the main conversation), project, model,
//                  first, last, requests, ... one tuple per run
//   agents:        harness, id, agent, type, ... the subagents with a type
//   spend:         harness, id, via, agent ("" for the main conversation), project, model,
//                  first, last, requests, tokens, context, since, ... one tuple per run
//   firsts:        day, harness, via, project, id, at, tokens, ...
//   wakes:         day, harness, via, project, id, kind, wakes, ...
//   openers:       harness, id, agent, parent, ... the subagents another subagent opened; an
//                  entry written before they were read has no such part, and reads as none
// Within each tuple the strings come first: `refs` is how many.

/** An encoded tally, as `checkTally` accepted it. */
type EncodedTally = [
  number[],
  (number | number[])[],
  number[],
  number[],
  number[],
  number[],
  number[],
  number[],
  number[],
  number[],
  number[],
  number[],
  number[],
  number[],
  number[],
  number[],
  number[],
  number[],
  number[],
  number[]?,
];

const USAGE_SESSION_STRIDE = 11;
const USAGE_SESSION_REFS = 5;
const USAGE_TOKEN_STRIDE = 16;
const USAGE_TOKEN_REFS = 6;
const USAGE_TURN_LONGER = 16;
const USAGE_TURN_STRIDE = USAGE_TURN_LONGER + TURN_LENGTH_SECONDS.length;
const USAGE_TURN_REFS = 5;
const USAGE_HOUR_STRIDE = 7;
const USAGE_HOUR_REFS = 3;
const USAGE_TOOL_STRIDE = 6;
const USAGE_TOOL_REFS = 4;
const USAGE_LIMIT_STRIDE = 8;
const USAGE_LIMIT_REFS = 2;
const USAGE_THREAD_STRIDE = 7;
const USAGE_THREAD_REFS = 5;
const TITLE_STRIDE = 3;
const USAGE_SKILL_STRIDE = 7;
const USAGE_SKILL_REFS = 6;
const ACTIVITY_STRIDE = 9;
const ACTIVITY_REFS = 6;
const AGENT_STRIDE = 4;
const OPENER_STRIDE = 4;
const SPEND_STRIDE = 6 + SPEND_FIELDS;
const SPEND_REFS = 6;
const FIRST_STRIDE = 7;
const FIRST_REFS = 5;
const WAKE_STRIDE = 7;
const WAKE_REFS = 6;

/** A limit reading's optional value as a tuple holds it. */
const gauge = (value: number | undefined) => value ?? -1;
const ungauge = (value: number) => (value === -1 ? undefined : value);

const encodeTally = (tally: Tally, table: StringTable): unknown => {
  const sessions: number[] = [];
  for (const cell of tally.sessions) {
    sessions.push(table.ref(cell.day), table.ref(cell.harness), table.ref(cell.via));
    sessions.push(cell.sessions, cell.fixedTokens, cell.measured);
  }
  const cells: unknown[] = [];
  let group: number[] = [];
  let last: Cell | undefined;
  for (const cell of tally.cells) {
    if (last?.day !== cell.day || last.harness !== cell.harness || last.via !== cell.via) {
      group = [];
      cells.push(table.ref(cell.day), table.ref(cell.harness), table.ref(cell.via), group);
    }
    group.push(
      table.ref(cell.item),
      cell.sessions,
      cell.bare,
      cell.chars,
      cell.byModel,
      cell.byUser,
    );
    last = cell;
  }
  const versions: number[] = [];
  for (const seen of tally.versions) {
    versions.push(table.ref(seen.harness), table.ref(seen.day), table.ref(seen.version));
  }
  const windows: number[] = [];
  for (const seen of tally.windows ?? []) {
    windows.push(table.ref(seen.harness), table.ref(seen.day), seen.tokens);
  }
  const usageSessions: number[] = [];
  for (const cell of tally.usage?.sessions ?? []) {
    usageSessions.push(
      table.ref(cell.day),
      table.ref(cell.harness),
      table.ref(cell.via),
      table.ref(cell.project),
      table.ref(cell.thread),
      cell.sessions,
      cell.compacted,
      cell.compactions,
      cell.manualCompactions,
      cell.spoke ?? 0,
      cell.yelled ?? 0,
    );
  }
  const usageTokens: number[] = [];
  for (const cell of tally.usage?.tokens ?? []) {
    usageTokens.push(
      table.ref(cell.day),
      table.ref(cell.harness),
      table.ref(cell.via),
      table.ref(cell.project),
      table.ref(cell.thread),
      table.ref(cell.model),
      cell.requests,
      cell.input,
      cell.output,
      cell.reasoning,
      cell.cacheRead,
      cell.cacheWrite,
      cell.cacheWrite5m,
      cell.cacheWrite1h,
      cell.cacheRewrite,
      cell.activeSeconds ?? 0,
    );
  }
  const usage = tally.usage;
  const usageTurns: number[] = [];
  for (const cell of usage?.turns ?? []) {
    usageTurns.push(
      table.ref(cell.day),
      table.ref(cell.harness),
      table.ref(cell.via),
      table.ref(cell.project),
      table.ref(cell.thread),
      cell.turns,
      cell.interrupted,
      cell.timed,
      cell.durationMs,
      cell.toolCalls,
      cell.withSubagents,
      cell.spoke ?? 0,
      cell.yelled ?? 0,
      cell.shouted ?? 0,
      cell.swore ?? 0,
      cell.thanked ?? 0,
    );
    if (cell.longer) usageTurns.push(...cell.longer);
    else for (const _ of TURN_LENGTH_SECONDS) usageTurns.push(0);
  }
  const usageHours: number[] = [];
  for (const cell of usage?.hours ?? []) {
    usageHours.push(
      table.ref(cell.day),
      table.ref(cell.harness),
      table.ref(cell.thread),
      cell.hour,
      cell.requests,
      cell.turns,
      cell.activeSeconds ?? 0,
    );
  }
  const usageTools: number[] = [];
  for (const cell of usage?.tools ?? []) {
    usageTools.push(
      table.ref(cell.day),
      table.ref(cell.harness),
      table.ref(cell.thread),
      table.ref(cell.tool),
      cell.calls,
      cell.unattributedMcp ?? 0,
    );
  }
  const usageLimits: number[] = [];
  for (const cell of usage?.limits ?? []) {
    usageLimits.push(
      table.ref(cell.day),
      table.ref(cell.harness),
      cell.windowMinutes,
      cell.reached,
      gauge(cell.usedPercent),
      gauge(cell.at),
      gauge(cell.resetsAt),
      gauge(cell.peakUsedPercent),
    );
  }
  const usageThreads: number[] = [];
  for (const cell of usage?.threads ?? []) {
    usageThreads.push(
      table.ref(cell.day),
      table.ref(cell.harness),
      table.ref(cell.via),
      table.ref(cell.project),
      table.ref(cell.id),
      cell.requests,
      cell.tokens,
    );
  }
  const titles: number[] = [];
  for (const title of usage?.titles ?? []) {
    titles.push(table.ref(title.harness), table.ref(title.id), table.ref(title.title));
  }
  const usageSkills: number[] = [];
  for (const cell of usage?.skills ?? []) {
    usageSkills.push(
      table.ref(cell.day),
      table.ref(cell.harness),
      table.ref(cell.via),
      table.ref(cell.project),
      table.ref(cell.thread),
      table.ref(cell.item),
      cell.calls,
    );
  }
  const activity: number[] = [];
  for (const cell of usage?.activity ?? []) {
    const refs = [cell.harness, cell.id, cell.via, cell.agent ?? "", cell.project, cell.model].map(
      (text) => table.ref(text),
    );
    for (let index = 0; index + 2 < cell.runs.length; index += 3) {
      activity.push(...refs, cell.runs[index]!, cell.runs[index + 1]!, cell.runs[index + 2]!);
    }
  }
  const agents: number[] = [];
  const openers: number[] = [];
  for (const { harness, id, agent, type } of usage?.agents ?? [])
    agents.push(...[harness, id, agent, type].map((text) => table.ref(text)));
  for (const { harness, id, agent, parent } of usage?.agentTree ?? [])
    if (parent !== undefined)
      openers.push(...[harness, id, agent, parent].map((text) => table.ref(text)));
  const spend: number[] = [];
  for (const cell of tally.spend ?? []) {
    const refs = [cell.harness, cell.id, cell.via, cell.agent ?? "", cell.project, cell.model].map(
      (text) => table.ref(text),
    );
    for (let index = 0; index + SPEND_FIELDS - 1 < cell.runs.length; index += SPEND_FIELDS)
      spend.push(...refs, ...cell.runs.slice(index, index + SPEND_FIELDS));
  }
  return [
    sessions,
    cells,
    versions,
    windows,
    usageSessions,
    usageTokens,
    usageTurns,
    usageHours,
    usageTools,
    usageLimits,
    usageThreads,
    titles,
    usageSkills,
    (tally.listedSkills ?? []).flatMap((listed) => [table.ref(listed.day), table.ref(listed.item)]),
    activity,
    agents,
    spend,
    (tally.firsts ?? []).flatMap((first) => [
      ...[first.day, first.harness, first.via, first.project, first.id].map((text) =>
        table.ref(text),
      ),
      first.at,
      first.tokens,
    ]),
    (tally.wakes ?? []).flatMap((cell) => [
      ...[cell.day, cell.harness, cell.via, cell.project, cell.id, cell.kind].map((text) =>
        table.ref(text),
      ),
      cell.wakes,
    ]),
    openers,
  ];
};

/** Throws Malformed unless `raw` is an encoded tally. */
const checkTally = (raw: unknown, decoder: Decoder): EncodedTally => {
  if (!Array.isArray(raw) || (raw.length !== 19 && raw.length !== 20)) throw new Malformed();
  const [
    sessions,
    groups,
    versions,
    windows,
    usageSessions,
    usageTokens,
    usageTurns,
    usageHours,
    usageTools,
    usageLimits,
    usageThreads,
    titles,
    usageSkills,
    listedSkills,
    activity,
    agents,
    spend,
    firsts,
    wakes,
    openers = [],
  ] = raw as unknown[];
  const flatSessions = decoder.tuples(sessions, 6);
  for (let index = 0; index < flatSessions.length; index += 6) {
    decoder.day(flatSessions[index]);
    decoder.text(flatSessions[index + 1]);
    decoder.text(flatSessions[index + 2]);
    for (let at = 3; at < 6; at += 1) decoder.count(flatSessions[index + at]);
  }
  const flatGroups = decoder.tuples(groups, 4);
  for (let index = 0; index < flatGroups.length; index += 4) {
    decoder.day(flatGroups[index]);
    decoder.text(flatGroups[index + 1]);
    decoder.text(flatGroups[index + 2]);
    const items = decoder.tuples(flatGroups[index + 3], 6);
    for (let at = 0; at < items.length; at += 6) {
      decoder.text(items[at]);
      for (let count = 1; count < 6; count += 1) decoder.count(items[at + count]);
    }
  }
  const flatVersions = decoder.tuples(versions, 3);
  for (let index = 0; index < flatVersions.length; index += 3) {
    decoder.text(flatVersions[index]);
    decoder.day(flatVersions[index + 1]);
    decoder.text(flatVersions[index + 2]);
  }
  const flatWindows = decoder.tuples(windows, 3);
  for (let index = 0; index < flatWindows.length; index += 3) {
    decoder.text(flatWindows[index]);
    decoder.day(flatWindows[index + 1]);
    decoder.count(flatWindows[index + 2]);
  }
  const flatUsageSessions = decoder.tuples(usageSessions, USAGE_SESSION_STRIDE);
  for (let index = 0; index < flatUsageSessions.length; index += USAGE_SESSION_STRIDE) {
    decoder.day(flatUsageSessions[index]);
    for (let at = 1; at < USAGE_SESSION_REFS - 1; at += 1)
      decoder.text(flatUsageSessions[index + at]);
    decoder.thread(flatUsageSessions[index + USAGE_SESSION_REFS - 1]);
    for (let at = USAGE_SESSION_REFS; at < USAGE_SESSION_STRIDE; at += 1)
      decoder.count(flatUsageSessions[index + at]);
  }
  const flatUsageTokens = decoder.tuples(usageTokens, USAGE_TOKEN_STRIDE);
  for (let index = 0; index < flatUsageTokens.length; index += USAGE_TOKEN_STRIDE) {
    decoder.day(flatUsageTokens[index]);
    for (let at = 1; at < USAGE_TOKEN_REFS; at += 1) {
      if (at === 4) decoder.thread(flatUsageTokens[index + at]);
      else decoder.text(flatUsageTokens[index + at]);
    }
    for (let at = USAGE_TOKEN_REFS; at < USAGE_TOKEN_STRIDE; at += 1)
      decoder.count(flatUsageTokens[index + at]);
  }
  const flatUsageTurns = decoder.tuples(usageTurns, USAGE_TURN_STRIDE);
  for (let index = 0; index < flatUsageTurns.length; index += USAGE_TURN_STRIDE) {
    decoder.day(flatUsageTurns[index]);
    for (let at = 1; at < USAGE_TURN_REFS - 1; at += 1) decoder.text(flatUsageTurns[index + at]);
    decoder.thread(flatUsageTurns[index + USAGE_TURN_REFS - 1]);
    for (let at = USAGE_TURN_REFS; at < USAGE_TURN_STRIDE; at += 1)
      decoder.count(flatUsageTurns[index + at]);
  }
  const flatUsageHours = decoder.tuples(usageHours, USAGE_HOUR_STRIDE);
  for (let index = 0; index < flatUsageHours.length; index += USAGE_HOUR_STRIDE) {
    decoder.day(flatUsageHours[index]);
    decoder.text(flatUsageHours[index + 1]);
    decoder.thread(flatUsageHours[index + 2]);
    if (decoder.count(flatUsageHours[index + 3]) > 23) throw new Malformed();
    for (let at = 4; at < USAGE_HOUR_STRIDE; at += 1) decoder.count(flatUsageHours[index + at]);
  }
  const flatUsageTools = decoder.tuples(usageTools, USAGE_TOOL_STRIDE);
  for (let index = 0; index < flatUsageTools.length; index += USAGE_TOOL_STRIDE) {
    decoder.day(flatUsageTools[index]);
    decoder.text(flatUsageTools[index + 1]);
    decoder.thread(flatUsageTools[index + 2]);
    decoder.text(flatUsageTools[index + 3]);
    decoder.count(flatUsageTools[index + 4]);
    decoder.count(flatUsageTools[index + 5]);
  }
  const flatUsageLimits = decoder.tuples(usageLimits, USAGE_LIMIT_STRIDE);
  for (let index = 0; index < flatUsageLimits.length; index += USAGE_LIMIT_STRIDE) {
    decoder.day(flatUsageLimits[index]);
    decoder.text(flatUsageLimits[index + 1]);
    decoder.count(flatUsageLimits[index + 2]);
    decoder.count(flatUsageLimits[index + 3]);
    for (let at = 4; at < USAGE_LIMIT_STRIDE; at += 1) decoder.gauge(flatUsageLimits[index + at]);
  }
  const flatUsageThreads = decoder.tuples(usageThreads, USAGE_THREAD_STRIDE);
  for (let index = 0; index < flatUsageThreads.length; index += USAGE_THREAD_STRIDE) {
    decoder.day(flatUsageThreads[index]);
    for (let at = 1; at < USAGE_THREAD_REFS; at += 1) decoder.text(flatUsageThreads[index + at]);
    for (let at = USAGE_THREAD_REFS; at < USAGE_THREAD_STRIDE; at += 1)
      decoder.count(flatUsageThreads[index + at]);
  }
  const flatTitles = decoder.tuples(titles, TITLE_STRIDE);
  for (const ref of flatTitles) decoder.text(ref);
  const flatUsageSkills = decoder.tuples(usageSkills, USAGE_SKILL_STRIDE);
  for (let index = 0; index < flatUsageSkills.length; index += USAGE_SKILL_STRIDE) {
    decoder.day(flatUsageSkills[index]);
    for (let at = 1; at < USAGE_SKILL_REFS; at += 1) {
      if (at === 4) decoder.thread(flatUsageSkills[index + at]);
      else decoder.text(flatUsageSkills[index + at]);
    }
    decoder.count(flatUsageSkills[index + USAGE_SKILL_REFS]);
  }
  const flatListed = decoder.tuples(listedSkills, 2);
  for (let index = 0; index < flatListed.length; index += 2) {
    decoder.day(flatListed[index]);
    decoder.text(flatListed[index + 1]);
  }
  const flatActivity = decoder.tuples(activity, ACTIVITY_STRIDE);
  for (let index = 0; index < flatActivity.length; index += ACTIVITY_STRIDE) {
    for (let at = 0; at < ACTIVITY_REFS; at += 1) decoder.text(flatActivity[index + at]);
    for (let at = ACTIVITY_REFS; at < ACTIVITY_STRIDE; at += 1)
      decoder.count(flatActivity[index + at]);
  }
  for (const ref of decoder.tuples(agents, AGENT_STRIDE)) decoder.text(ref);
  const flatSpend = decoder.tuples(spend, SPEND_STRIDE);
  for (let index = 0; index < flatSpend.length; index += SPEND_STRIDE) {
    for (let at = 0; at < SPEND_REFS; at += 1) decoder.text(flatSpend[index + at]);
    for (let at = SPEND_REFS; at < SPEND_STRIDE - 1; at += 1) decoder.count(flatSpend[index + at]);
    const since = flatSpend[index + SPEND_STRIDE - 1];
    if (since !== -1) decoder.count(since);
  }
  const flatFirsts = decoder.tuples(firsts, FIRST_STRIDE);
  for (let index = 0; index < flatFirsts.length; index += FIRST_STRIDE) {
    decoder.day(flatFirsts[index]);
    for (let at = 1; at < FIRST_REFS; at += 1) decoder.text(flatFirsts[index + at]);
    for (let at = FIRST_REFS; at < FIRST_STRIDE; at += 1) decoder.count(flatFirsts[index + at]);
  }
  const flatWakes = decoder.tuples(wakes, WAKE_STRIDE);
  for (let index = 0; index < flatWakes.length; index += WAKE_STRIDE) {
    decoder.day(flatWakes[index]);
    for (let at = 1; at < WAKE_REFS; at += 1) decoder.text(flatWakes[index + at]);
    decoder.count(flatWakes[index + WAKE_REFS]);
  }
  for (const ref of decoder.tuples(openers, OPENER_STRIDE)) decoder.text(ref);
  return raw as EncodedTally;
};

/** Adds an encoded tally's counters inside the sum's windows to it, building no Tally. */
const addTally = (sum: Accumulator, raw: EncodedTally, strings: readonly string[]): void => {
  const [
    sessions,
    groups,
    versions,
    windows,
    usageSessions,
    usageTokens,
    usageTurns,
    usageHours,
    usageTools,
    usageLimits,
    usageThreads,
    titles,
    usageSkills,
    listedSkills,
    activity,
    agents,
    spend,
    firsts,
    wakes,
    openers = [],
  ] = raw;
  for (let index = 0; index < sessions.length; index += 6) {
    const day = strings[sessions[index]!]!;
    if (!sum.keep(day)) continue;
    const cell = sum.session(day, strings[sessions[index + 1]!]!, strings[sessions[index + 2]!]!);
    cell.sessions += sessions[index + 3]!;
    cell.fixedTokens += sessions[index + 4]!;
    cell.measured += sessions[index + 5]!;
  }
  for (let index = 0; index < groups.length; index += 4) {
    const day = strings[groups[index] as number]!;
    if (!sum.keep(day)) continue;
    const harness = strings[groups[index + 1] as number]!;
    const via = strings[groups[index + 2] as number]!;
    const items = groups[index + 3] as number[];
    for (let at = 0; at < items.length; at += 6) {
      const cell = sum.cell(day, harness, via, strings[items[at]!]!);
      cell.sessions += items[at + 1]!;
      cell.bare += items[at + 2]!;
      cell.chars += items[at + 3]!;
      cell.byModel += items[at + 4]!;
      cell.byUser += items[at + 5]!;
    }
  }
  for (let index = 0; index < versions.length; index += 3) {
    const day = strings[versions[index + 1]!]!;
    if (!sum.keep(day)) continue;
    const harness = strings[versions[index]!]!;
    sum.version({ harness, day, version: strings[versions[index + 2]!]! });
  }
  for (let index = 0; index < windows.length; index += 3) {
    const day = strings[windows[index + 1]!]!;
    if (sum.keep(day))
      sum.window({ harness: strings[windows[index]!]!, day, tokens: windows[index + 2]! });
  }
  for (let index = 0; index < usageSessions.length; index += USAGE_SESSION_STRIDE) {
    const day = strings[usageSessions[index]!]!;
    if (!sum.keepUsage(day)) continue;
    const at = (offset: number) => usageSessions[index + offset]!;
    const cell = sum.usageSession({
      day,
      harness: strings[at(1)]!,
      via: strings[at(2)]!,
      project: strings[at(3)]!,
      thread: strings[at(4)] as Thread,
    });
    cell.sessions += at(5);
    cell.compacted += at(6);
    cell.compactions += at(7);
    cell.manualCompactions += at(8);
    if (at(9)) cell.spoke = (cell.spoke ?? 0) + at(9);
    if (at(10)) cell.yelled = (cell.yelled ?? 0) + at(10);
  }
  for (let index = 0; index < usageTokens.length; index += USAGE_TOKEN_STRIDE) {
    const day = strings[usageTokens[index]!]!;
    if (!sum.keepUsage(day)) continue;
    const at = (offset: number) => usageTokens[index + offset]!;
    const cell = sum.usageTokens({
      day,
      harness: strings[at(1)]!,
      via: strings[at(2)]!,
      project: strings[at(3)]!,
      thread: strings[at(4)] as Thread,
      model: strings[at(5)]!,
    });
    cell.requests += at(6);
    cell.input += at(7);
    cell.output += at(8);
    cell.reasoning += at(9);
    cell.cacheRead += at(10);
    cell.cacheWrite += at(11);
    cell.cacheWrite5m += at(12);
    cell.cacheWrite1h += at(13);
    cell.cacheRewrite += at(14);
    if (at(15)) cell.activeSeconds = (cell.activeSeconds ?? 0) + at(15);
  }
  for (let index = 0; index < usageTurns.length; index += USAGE_TURN_STRIDE) {
    const day = strings[usageTurns[index]!]!;
    if (!sum.keepUsage(day)) continue;
    const at = (offset: number) => usageTurns[index + offset]!;
    const cell = sum.usageTurn({
      day,
      harness: strings[at(1)]!,
      via: strings[at(2)]!,
      project: strings[at(3)]!,
      thread: strings[at(4)] as Thread,
    });
    cell.turns += at(5);
    cell.interrupted += at(6);
    cell.timed += at(7);
    cell.durationMs += at(8);
    cell.toolCalls += at(9);
    cell.withSubagents += at(10);
    if (at(11)) cell.spoke = (cell.spoke ?? 0) + at(11);
    if (at(12)) cell.yelled = (cell.yelled ?? 0) + at(12);
    if (at(13)) cell.shouted = (cell.shouted ?? 0) + at(13);
    if (at(14)) cell.swore = (cell.swore ?? 0) + at(14);
    if (at(15)) cell.thanked = (cell.thanked ?? 0) + at(15);
    // Entries never rise, so a first entry of 0 is a turn cell with no lengths.
    if (at(USAGE_TURN_LONGER)) {
      const longer = (cell.longer ??= TURN_LENGTH_SECONDS.map(() => 0));
      for (let entry = 0; entry < longer.length; entry += 1)
        longer[entry]! += at(USAGE_TURN_LONGER + entry);
    }
  }
  for (let index = 0; index < usageHours.length; index += USAGE_HOUR_STRIDE) {
    const day = strings[usageHours[index]!]!;
    if (!sum.keepUsage(day)) continue;
    const at = (offset: number) => usageHours[index + offset]!;
    const cell = sum.usageHour({
      day,
      harness: strings[at(1)]!,
      thread: strings[at(2)] as Thread,
      hour: at(3),
    });
    cell.requests += at(4);
    cell.turns += at(5);
    if (at(6)) cell.activeSeconds = (cell.activeSeconds ?? 0) + at(6);
  }
  for (let index = 0; index < usageTools.length; index += USAGE_TOOL_STRIDE) {
    const day = strings[usageTools[index]!]!;
    if (!sum.keepUsage(day)) continue;
    const at = (offset: number) => usageTools[index + offset]!;
    sum.addUsageTool(
      {
        day,
        harness: strings[at(1)]!,
        thread: strings[at(2)] as Thread,
        tool: strings[at(3)]!,
      },
      at(4),
      at(5),
    );
  }
  for (let index = 0; index < usageLimits.length; index += USAGE_LIMIT_STRIDE) {
    const day = strings[usageLimits[index]!]!;
    if (!sum.keepUsage(day)) continue;
    const at = (offset: number) => usageLimits[index + offset]!;
    const usedPercent = ungauge(at(4));
    const readAt = ungauge(at(5));
    const resetsAt = ungauge(at(6));
    const peakUsedPercent = ungauge(at(7));
    sum.usageLimit({
      day,
      harness: strings[at(1)]!,
      windowMinutes: at(2),
      reached: at(3),
      ...(usedPercent === undefined ? {} : { usedPercent }),
      ...(readAt === undefined ? {} : { at: readAt }),
      ...(resetsAt === undefined ? {} : { resetsAt }),
      ...(peakUsedPercent === undefined ? {} : { peakUsedPercent }),
    });
  }
  for (let index = 0; index < usageThreads.length; index += USAGE_THREAD_STRIDE) {
    const day = strings[usageThreads[index]!]!;
    if (!sum.keepUsage(day)) continue;
    const at = (offset: number) => usageThreads[index + offset]!;
    const cell = sum.usageThread({
      day,
      harness: strings[at(1)]!,
      via: strings[at(2)]!,
      project: strings[at(3)]!,
      id: strings[at(4)]!,
    });
    cell.requests += at(5);
    cell.tokens += at(6);
  }
  for (let index = 0; index < titles.length; index += TITLE_STRIDE) {
    sum.title({
      harness: strings[titles[index]!]!,
      id: strings[titles[index + 1]!]!,
      title: strings[titles[index + 2]!]!,
    });
  }
  for (let index = 0; index < usageSkills.length; index += USAGE_SKILL_STRIDE) {
    const day = strings[usageSkills[index]!]!;
    if (!sum.keepUsage(day)) continue;
    const at = (offset: number) => usageSkills[index + offset]!;
    sum.addUsageSkill(
      {
        day,
        harness: strings[at(1)]!,
        via: strings[at(2)]!,
        project: strings[at(3)]!,
        thread: strings[at(4)] as Thread,
        item: strings[at(5)]!,
      },
      at(6),
    );
  }
  for (let index = 0; index < listedSkills.length; index += 2)
    sum.listedSkill(strings[listedSkills[index]!]!, strings[listedSkills[index + 1]!]!);
  for (let index = 0; index < activity.length; index += ACTIVITY_STRIDE) {
    const at = (offset: number) => activity[index + offset]!;
    const last = at(7);
    if (!sum.keepUsage(new Date(last * 1000).toISOString().slice(0, 10))) continue;
    const agent = strings[at(3)]!;
    sum.activity(
      {
        harness: strings[at(0)]!,
        id: strings[at(1)]!,
        via: strings[at(2)]!,
        ...(agent ? { agent } : {}),
        project: strings[at(4)]!,
        model: strings[at(5)]!,
      },
      [at(6), last, at(8)],
    );
  }
  for (let index = 0; index < agents.length; index += AGENT_STRIDE) {
    sum.agent({
      harness: strings[agents[index]!]!,
      id: strings[agents[index + 1]!]!,
      agent: strings[agents[index + 2]!]!,
      type: strings[agents[index + 3]!]!,
    });
  }
  for (let index = 0; index < openers.length; index += OPENER_STRIDE) {
    sum.agent({
      harness: strings[openers[index]!]!,
      id: strings[openers[index + 1]!]!,
      agent: strings[openers[index + 2]!]!,
      parent: strings[openers[index + 3]!]!,
    });
  }
  for (let index = 0; index < spend.length; index += SPEND_STRIDE) {
    const at = (offset: number) => spend[index + offset]!;
    const last = at(SPEND_REFS + 1);
    if (!sum.keepUsage(new Date(last * 1000).toISOString().slice(0, 10))) continue;
    const agent = strings[at(3)]!;
    sum.spend(
      {
        harness: strings[at(0)]!,
        id: strings[at(1)]!,
        via: strings[at(2)]!,
        ...(agent ? { agent } : {}),
        project: strings[at(4)]!,
        model: strings[at(5)]!,
      },
      spend.slice(index + SPEND_REFS, index + SPEND_STRIDE),
    );
  }
  for (let index = 0; index < firsts.length; index += FIRST_STRIDE) {
    const at = (offset: number) => firsts[index + offset]!;
    sum.first({
      day: strings[at(0)]!,
      harness: strings[at(1)]!,
      via: strings[at(2)]!,
      project: strings[at(3)]!,
      id: strings[at(4)]!,
      at: at(5),
      tokens: at(6),
    });
  }
  for (let index = 0; index < wakes.length; index += WAKE_STRIDE) {
    const at = (offset: number) => wakes[index + offset]!;
    sum.addWakes(
      {
        day: strings[at(0)]!,
        harness: strings[at(1)]!,
        via: strings[at(2)]!,
        project: strings[at(3)]!,
        id: strings[at(4)]!,
        kind: strings[at(5)]!,
      },
      at(6),
    );
  }
};

/** The Tally of an encoded tally. */
const decodeTally = (raw: EncodedTally, strings: readonly string[]): Tally => {
  const sum = new Accumulator();
  addTally(sum, raw, strings);
  return sum.result();
};

/** `flat`'s tuples of `stride` with their first `refs` moved from one table to another. */
const retableTuples = (
  flat: readonly number[],
  stride: number,
  refs: number,
  from: readonly string[],
  to: StringTable,
): number[] => flat.map((value, index) => (index % stride < refs ? to.ref(from[value]!) : value));

/** An encoded tally moved from one table to another, without decoding it. */
const retableTally = (
  raw: EncodedTally,
  from: readonly string[],
  to: StringTable,
): EncodedTally => {
  const [
    sessions,
    groups,
    versions,
    windows,
    usageSessions,
    usageTokens,
    usageTurns,
    usageHours,
    usageTools,
    usageLimits,
    usageThreads,
    titles,
    usageSkills,
    listedSkills,
    activity,
    agents,
    spend,
    firsts,
    wakes,
    openers = [],
  ] = raw;
  return [
    retableTuples(sessions, 6, 3, from, to),
    groups.map((value, index) =>
      index % 4 === 3
        ? retableTuples(value as number[], 6, 1, from, to)
        : to.ref(from[value as number]!),
    ),
    retableTuples(versions, 3, 3, from, to),
    retableTuples(windows, 3, 2, from, to),
    retableTuples(usageSessions, USAGE_SESSION_STRIDE, USAGE_SESSION_REFS, from, to),
    retableTuples(usageTokens, USAGE_TOKEN_STRIDE, USAGE_TOKEN_REFS, from, to),
    retableTuples(usageTurns, USAGE_TURN_STRIDE, USAGE_TURN_REFS, from, to),
    retableTuples(usageHours, USAGE_HOUR_STRIDE, USAGE_HOUR_REFS, from, to),
    retableTuples(usageTools, USAGE_TOOL_STRIDE, USAGE_TOOL_REFS, from, to),
    retableTuples(usageLimits, USAGE_LIMIT_STRIDE, USAGE_LIMIT_REFS, from, to),
    retableTuples(usageThreads, USAGE_THREAD_STRIDE, USAGE_THREAD_REFS, from, to),
    retableTuples(titles, TITLE_STRIDE, TITLE_STRIDE, from, to),
    retableTuples(usageSkills, USAGE_SKILL_STRIDE, USAGE_SKILL_REFS, from, to),
    retableTuples(listedSkills, 2, 2, from, to),
    retableTuples(activity, ACTIVITY_STRIDE, ACTIVITY_REFS, from, to),
    retableTuples(agents, AGENT_STRIDE, AGENT_STRIDE, from, to),
    retableTuples(spend, SPEND_STRIDE, SPEND_REFS, from, to),
    retableTuples(firsts, FIRST_STRIDE, FIRST_REFS, from, to),
    retableTuples(wakes, WAKE_STRIDE, WAKE_REFS, from, to),
    retableTuples(openers, OPENER_STRIDE, OPENER_STRIDE, from, to),
  ];
};

// A CachedFile encodes as
// [size, mtimeMs, ctimeMs, hasTail (0 or 1), offset, guardLength, guardHash, state, tally, parent hash?].

const encodeFile = (file: CachedFile, state: unknown, tally: unknown): unknown[] => {
  const { position } = file;
  return [
    file.size,
    file.mtimeMs,
    file.ctimeMs,
    file.hasTail ? 1 : 0,
    position.offset,
    position.guardLength,
    position.guardHash,
    state,
    tally,
    ...(position.parentNamesHash === undefined ? [] : [position.parentNamesHash]),
  ];
};

/** An entry as the cache file holds it, its state and tally decoded only when they are read. */
interface OpenedFile {
  readonly file: CachedFile;
  readonly state: unknown;
  readonly tally: EncodedTally;
}

const decodeFile = (raw: unknown, decoder: Decoder): OpenedFile => {
  if (!Array.isArray(raw) || (raw.length !== 9 && raw.length !== 10)) throw new Malformed();
  const [
    size,
    mtimeMs,
    ctimeMs,
    hasTail,
    offset,
    guardLength,
    guardHash,
    state,
    tally,
    parentNamesHash,
  ] = raw;
  if (
    parentNamesHash !== undefined &&
    (typeof parentNamesHash !== "string" || !/^[\da-f]{64}$/u.test(parentNamesHash))
  ) {
    throw new Malformed();
  }
  if (typeof mtimeMs !== "number" || typeof ctimeMs !== "number") throw new Malformed();
  if (hasTail !== 0 && hasTail !== 1) throw new Malformed();
  checkValue(state, decoder);
  const encoded = checkTally(tally, decoder);
  let decoded: { value: unknown } | undefined;
  let decodedTally: Tally | undefined;
  const strings = decoder.strings;
  const file: CachedFile = {
    size: decoder.count(size),
    mtimeMs,
    ctimeMs,
    hasTail: hasTail === 1,
    position: {
      offset: decoder.count(offset),
      guardLength: decoder.count(guardLength),
      guardHash: decoder.count(guardHash),
      ...(parentNamesHash === undefined ? {} : { parentNamesHash }),
      get state() {
        decoded ??= { value: decodeValue(state, strings) };
        return decoded.value;
      },
    },
    get tally() {
      decodedTally ??= decodeTally(encoded, strings);
      return decodedTally;
    },
  };
  return { file, state, tally: encoded };
};

/** The cache file's document, when it is one this tool saved for this format. */
interface Document {
  readonly salt: string;
  readonly strings: string[];
  readonly files: Record<string, unknown>;
  readonly parents?: Record<string, unknown>;
}

const readDocument = async (
  file: string,
  tool: string,
  fingerprint: string,
): Promise<Document | undefined> => {
  try {
    const stored = storedDocument(await readFile(file));
    if (
      isRecord(stored) &&
      stored.tool === tool &&
      stored.format === fingerprint &&
      typeof stored.salt === "string" &&
      Array.isArray(stored.strings) &&
      stored.strings.every((text) => typeof text === "string") &&
      isRecord(stored.files) &&
      (stored.parents === undefined || isRecord(stored.parents))
    ) {
      return stored as unknown as Document;
    }
  } catch {
    // Missing, unreadable, or nested too deep to parse, which nothing loadsheet saved is.
  }
  return undefined;
};

/**
 * Opens one harness's cache in `dir`. A missing or stale cache (another tool version or
 * transcript format), and one whose contents are not what loadsheet wrote, opens empty, so the
 * run starts cold; a malformed entry opens as a miss.
 */
export const openCache = async (
  dir: string,
  harness: string,
  tool: string,
  format: TranscriptFormat<unknown>,
): Promise<HarnessCache> => {
  const file = join(dir, `${harness.replace(/[^\w.-]/gu, "_")}.json`);
  const fingerprint = formatFingerprint(format);
  const stored = await readDocument(file, tool, fingerprint);
  const entries = new Map(Object.entries(stored?.files ?? {}));
  const parents = new Map<string, ParentContext>();
  for (const [key, entry] of Object.entries(stored?.parents ?? {})) {
    if (!Array.isArray(entry) || entry.length !== 3) continue;
    const [stamp, hash, names] = entry as unknown[];
    if (
      typeof stamp === "string" &&
      typeof hash === "string" &&
      /^[\da-f]{64}$/u.test(hash) &&
      Array.isArray(names) &&
      names.every((name): name is string => typeof name === "string")
    )
      parents.set(key, { stamp, hash, names: new Set(names) });
  }
  const decoder = new Decoder(stored?.strings ?? []);
  const salt = stored?.salt;
  // A fresh salt per cold cache, so keys cannot be matched against a guessed path's hash.
  const keySalt = salt ?? randomBytes(16).toString("hex");

  /** Entries decoded by `get`, null when malformed. */
  const opened = new Map<string, CachedFile | null>();
  /** What the cache file holds for each CachedFile `get` returned, to sum and save it as it is. */
  const held = new WeakMap<CachedFile, OpenedFile>();

  const unchanged = (next: ReadonlyMap<string, CachedFile>) => {
    if (salt === undefined || next.size !== entries.size) return false;
    for (const [key, entry] of next) if (opened.get(key) !== entry) return false;
    return true;
  };

  return {
    key: (path) => sha256(`${keySalt}\u0000${path}`),
    getParent: (key) => parents.get(key),
    get(key) {
      let entry = opened.get(key);
      if (entry === undefined && entries.has(key)) {
        try {
          const decoded = decodeFile(entries.get(key), decoder);
          held.set(decoded.file, decoded);
          entry = decoded.file;
        } catch {
          // Malformed: read the transcript again, as if it were not cached.
          entry = null;
        }
        opened.set(key, entry);
      }
      return entry ?? undefined;
    },
    sum(files, window, usageWindow) {
      const sum = new Accumulator(window, usageWindow);
      for (const entry of files) {
        const encoded = held.get(entry)?.tally;
        if (encoded) addTally(sum, encoded, decoder.strings);
        else sum.tally(entry.tally);
      }
      return sum.result();
    },
    async save(next, nextParents = new Map<string, ParentContext>()) {
      if (
        unchanged(next) &&
        nextParents.size === parents.size &&
        [...nextParents].every(([key, context]) => parents.get(key) === context)
      )
        return;
      const temporary = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
      try {
        const table = new StringTable();
        const files: Record<string, unknown> = {};
        for (const [key, entry] of next) {
          const opened = held.get(entry);
          files[key] = opened
            ? encodeFile(
                entry,
                retable(opened.state, decoder.strings, table),
                retableTally(opened.tally, decoder.strings, table),
              )
            : encodeFile(
                entry,
                encodeValue(entry.position.state, table),
                encodeTally(entry.tally, table),
              );
        }
        const document = JSON.stringify({
          tool,
          format: fingerprint,
          salt: keySalt,
          strings: table.strings,
          files,
          ...(nextParents.size === 0
            ? {}
            : {
                parents: Object.fromEntries(
                  [...nextParents].map(([key, context]) => [
                    key,
                    [context.stamp, context.hash, [...context.names]],
                  ]),
                ),
              }),
        });
        await mkdir(dir, { recursive: true, mode: 0o700 });
        // A directory that was already there keeps its mode, so the names in it could be listed.
        await chmod(dir, 0o700);
        await writeFile(temporary, storedText(document), { mode: 0o600 });
        await rename(temporary, file);
      } catch {
        // The cache only saves time: a run that cannot write it still returns its Scan.
        await rm(temporary, { force: true }).catch(() => undefined);
      }
    },
  };
};
