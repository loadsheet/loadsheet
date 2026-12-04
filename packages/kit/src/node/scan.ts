import { execFile } from "node:child_process";
import { lstat, readdir, readFile, stat } from "node:fs/promises";
import { availableParallelism, homedir, hostname } from "node:os";
import { posix } from "node:path";
import { promisify } from "node:util";
import {
  ACTIVITY_SECONDS,
  SIGNALS,
  retainUsageAgents,
  type Backfill,
  type Day,
  type Grade,
  type Item,
  type Scan,
  type Signal,
} from "@loadsheet/schema";
import {
  buildScan,
  foldFacts,
  relabelTally,
  sumTallies,
  threadHash,
  type DrivenSession,
  type Files,
  type Harness,
  type HarnessScan,
  type MachineReader,
  type Place,
  type ProjectHint,
  type PullLink,
  type SessionDriver,
  type SessionStore,
  type Tally,
  type TranscriptFormat,
  type UsageAgentFact,
} from "../index.ts";
import { Accumulator } from "../sum.ts";
import { defaultCacheDir, openCache, type CachedFile, type HarnessCache } from "./cache.ts";
import { dirFiles } from "./files.ts";
import { createProjectResolver } from "./projects.ts";
import { reachesOf, withReach } from "./reach.ts";
import {
  listTranscriptFiles,
  readParentContext,
  type ParentContext,
  type TranscriptFile,
} from "./reader.ts";
import { readDriver, readStore, type DrivenId, type InputDocuments } from "./stores.ts";
import {
  openTranscriptPool,
  readTranscriptTally,
  type TranscriptJob,
  type TranscriptPool,
} from "./workers.ts";

export interface ScanMachineOptions {
  /** The harnesses to read; those without a `machine` reader are skipped. */
  readonly harnesses: readonly Harness[];
  /** Days of history for sessions, items and their counters, today included. */
  readonly days: number;
  /**
   * Days of usage history, today included; default every day the machine still has a record of.
   * Usage is not cut by `days`: transcripts older than it, and stores, are read for usage only.
   */
  readonly usageDays?: number;
  /** The tool and version writing the Scan, such as `loadsheet@0.0.1`; a new one starts the cache cold. */
  readonly tool: string;
  /** The machine's name; default the hostname. */
  readonly machine?: string;
  /** The scan time, which sets the window's last day; default now. */
  readonly now?: Date;
  /** Where things are; default this user's home and environment. */
  readonly place?: Place;
  /**
   * The cache directory, or false to read every transcript in full and write nothing; default
   * `defaultCacheDir(place)`. It is loadsheet's own: loadsheet makes it readable by this user
   * only, and writes no cache in a directory it cannot make so.
   */
  readonly cacheDir?: string | false;
  /** Transcript files read at once on this thread, when no worker reads them; default 16. */
  readonly concurrency?: number;
  /**
   * A module that calls `serveTranscripts` with the harnesses' formats. When given, and there is
   * enough to read, transcripts the cache does not hold are read on worker threads running it,
   * so a first run uses more than one core; else they are read on this thread.
   */
  readonly worker?: URL | string;
  /** The most worker threads to start; default one fewer than the cores. */
  readonly workers?: number;
  /** Bytes to read below which no worker thread starts; default MIN_POOLED_BYTES. */
  readonly minPooledBytes?: number;
  /**
   * Session stores no harness here owns, each with the id its Coverage row takes when it cannot be
   * read, such as T3 Code's database of the agents it drives. Their Facts name their own harness.
   */
  readonly stores?: readonly MachineStore[];
  /**
   * Tools that drive other agents and keep a record of each session, such as Paseo. A session one
   * recorded counts under its via: its transcripts' tallies are relabeled when they are summed, so
   * the cache keeps the via the transcript gives, and a store with a `driven` harness gets its ids.
   * What a record alone says counts only for a harness this scan reads no usage of.
   */
  readonly drivers?: readonly SessionDriver[];
  /** Called as transcript files are read: how many files and bytes of how many are done. */
  readonly onProgress?: (progress: ScanProgress) => void;
  /**
   * Called once with each harness's Items and its transcripts' Tally, the cached ones decoded and
   * the fresh ones summed, cut to the windows: before the stores add to it, projects resolve or
   * activity is cut to its last days. `loadsheet usage query` builds its tables from it.
   */
  readonly onTallies?: (parts: readonly HarnessScan[], stores: StoresQueried) => void;
}

/** What the session stores add to `onTallies`: each pull request with the thread that linked it. */
export interface StoresQueried {
  readonly pulls: readonly PullLink[];
}

/** A session store and the id its Coverage row takes when it cannot be read. */
export type MachineStore = SessionStore & { readonly harness: string };

/** How far a scan has got through every harness's transcript files. */
export interface ScanProgress {
  /** Files read, from the cache or in full. */
  readonly done: number;
  /** Files to read. */
  readonly total: number;
  /** Bytes read, counting those the cache holds as read at once. */
  readonly doneBytes: number;
  /** Bytes of every file to read. */
  readonly totalBytes: number;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const dayOf = (ms: number): Day => new Date(ms).toISOString().slice(0, 10);

/** The window of `days` days ending on `now`'s UTC day, and the instant it starts. */
export const scanWindow = (now: Date, days: number): { window: [Day, Day]; sinceMs: number } => {
  if (!Number.isSafeInteger(days) || days < 1)
    throw new Error("days must be a whole number of 1 or more");
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const sinceMs = today - (days - 1) * DAY_MS;
  return { window: [dayOf(sinceMs), dayOf(today)], sinceMs };
};

/** `path` by its spelling alone, without a trailing `/`, as the adapters' `normalPath` spells it. */
const normal = (path: string) => posix.normalize(path).replace(/(?<=.)\/+$/u, "");

/** `path` keyed `~/...` under `home`, and absolute elsewhere. */
const homeKey = (path: string, home: string) => {
  const windows = /^[A-Za-z]:[\\/]/u.test(home);
  const root = normal(windows ? home.replaceAll("\\", "/") : home);
  const at = normal(windows ? path.replaceAll("\\", "/") : path);
  const base = windows ? root.toLowerCase() : root;
  const key = windows ? at.toLowerCase() : at;
  if (key === base) return "~";
  return key.startsWith(`${base}/`) ? `~/${at.slice(base.length + 1)}` : at;
};

/** A source file a harness names, such as `~/.claude.json`, which grows with use past MAX_FILE_BYTES. */
const MAX_SOURCE_FILE_BYTES = 64 * 1024 * 1024;

interface SourceFile {
  text: () => Promise<string | undefined>;
  size: () => Promise<number | undefined>;
  modified: () => Promise<number | undefined>;
  isDirect?: () => Promise<boolean>;
}

/**
 * The paths a source names: itself, or with a `*` segment, such as Claude Code's
 * `projects/*` + `/memory`, every folder at that level that holds the rest of the path.
 */
const expandSource = async (source: string): Promise<{ source: string; globRoot?: string }[]> => {
  const star = source.indexOf("/*/");
  if (star === -1) return [{ source }];
  const parent = source.slice(0, star);
  const rest = source.slice(star + 2);
  const names = await readdir(parent).catch(() => [] as string[]);
  return names.sort().map((name) => ({ source: `${parent}/${name}${rest}`, globRoot: parent }));
};

const directFrom = async (root: string, file: string): Promise<boolean> => {
  const segments = file.slice(root.length + 1).split("/");
  let at = root;
  for (const [index, segment] of segments.entries()) {
    at += `/${segment}`;
    const info = await lstat(at).catch(() => undefined);
    if (!(index === segments.length - 1 ? info?.isFile() : info?.isDirectory())) return false;
  }
  return true;
};

/**
 * A harness's sources as one Files; a source that is missing or unreadable is left out. A source
 * may hold one `*` folder segment, which matches every folder at that level.
 */
const sourceFiles = async (sources: readonly string[], home: string): Promise<Files> => {
  // Every source is looked at once, and their files are keyed in the sources' order.
  const expanded = (await Promise.all(sources.map(expandSource))).flat();
  const found = await Promise.all(
    expanded.map(async ({ source, globRoot }): Promise<[string, SourceFile][]> => {
      const info = await stat(source).catch(() => undefined);
      const key = homeKey(source, home);
      if (info?.isDirectory()) {
        const files = await dirFiles(source).catch(() => undefined);
        return (files?.paths ?? []).map((path) => [
          `${key}/${path}`,
          {
            text: () => files!.text(path).catch(() => undefined),
            size: () => files!.size!(path).catch(() => undefined),
            modified: () => files!.modified!(path).catch(() => undefined),
            ...(globRoot === undefined
              ? {}
              : { isDirect: () => directFrom(globRoot, `${source}/${path}`) }),
          },
        ]);
      }
      if (info?.isFile()) {
        return [
          [
            key,
            {
              text: async () =>
                info.size > MAX_SOURCE_FILE_BYTES
                  ? undefined
                  : readFile(source, "utf8").catch(() => undefined),
              modified: async () => info.mtimeMs,
              size: async () => info.size,
              ...(globRoot === undefined ? {} : { isDirect: () => directFrom(globRoot, source) }),
            },
          ],
        ];
      }
      return [];
    }),
  );
  const readers = new Map(found.flat());
  return {
    paths: [...readers.keys()].sort(),
    text: async (path) => readers.get(path)?.text(),
    size: async (path) => readers.get(path)?.size(),
    modified: async (path) => readers.get(path)?.modified(),
    isDirect: async (path) => readers.get(path)?.isDirect?.(),
  };
};

/** Runs `task` on every item, at most `limit` at a time. */
const eachLimited = async <T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<void>,
): Promise<void> => {
  const queue = items.values();
  const worker = async () => {
    for (const item of queue) await task(item);
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
};

const exists = (path: string) =>
  stat(path).then(
    () => true,
    () => false,
  );

/** Every transcript file under `roots` changed since `sinceMs`, each once. */
const transcriptFiles = async (roots: readonly string[], sinceMs: number) => {
  const listed = await Promise.all(roots.map((root) => listTranscriptFiles(root, sinceMs)));
  const files = new Map<string, TranscriptFile>();
  for (const { files: found } of listed) for (const file of found) files.set(file.path, file);
  return [...files.values()];
};

/** Less than this to read is read on this thread: starting a worker would cost more than it saves. */
export const MIN_POOLED_BYTES = 32 * 1024 * 1024;

/**
 * The worker threads worth starting for `files` files holding `bytes` bytes, at most `max`. Each
 * thread costs a start and a share of the cores and memory it runs beside, so the best count grows
 * far slower than the bytes: measured on 100 MB, 300 MB, 1.35 GB, 2.6 GB and 8 GB of transcripts
 * it was about 4, 6, 7, 6 to 11 and 11 to 15 threads, the fourth root of the MB, times 1.25. One
 * thread per 32 MB ran 10 to 20% slower from 300 MB up, using up to 30% more CPU.
 */
export const workersFor = (
  files: number,
  bytes: number,
  max: number,
  minPooledBytes = MIN_POOLED_BYTES,
): number => {
  if (bytes < minPooledBytes || files < 1 || max < 1) return 0;
  const best = Math.floor(1.25 * (bytes / (1024 * 1024)) ** 0.25);
  return Math.max(1, Math.min(max, files, best));
};

/** A transcript file the cache does not hold as it is, and the bytes of it to read. */
interface ToRead {
  readonly file: TranscriptFile;
  readonly parentContext?: ParentContext;
  readonly id?: string;
  readonly key?: string;
  readonly resume?: CachedFile;
  readonly bytes: number;
  /** Last changed before the window: it counts towards usage only. */
  readonly old: boolean;
  /** The via of the driver that drove its session, which its tallies count under. */
  readonly via?: string;
}

/** A transcript file the cache holds unchanged whose session a driver drove. */
interface DrivenCached {
  readonly file: CachedFile;
  readonly old: boolean;
  readonly via: string;
}

/** A tally's usage alone: what a transcript that last changed before the window gives. */
const usageOnly = (tally: Tally): Tally => ({
  sessions: [],
  cells: [],
  versions: [],
  ...(tally.usage ? { usage: tally.usage } : {}),
  ...(tally.listedSkills ? { listedSkills: tally.listedSkills } : {}),
  ...(tally.spend ? { spend: tally.spend } : {}),
  ...(tally.firsts ? { firsts: tally.firsts } : {}),
  ...(tally.wakes ? { wakes: tally.wakes } : {}),
});

/** One harness's transcript files: the cache, what it holds unchanged, and what to read. */
interface TranscriptPlan {
  readonly harness: string;
  readonly format: TranscriptFormat<unknown>;
  readonly listed: ReadonlySet<string>;
  readonly sidecar: Tally | undefined;
  readonly drivenByThread: ReadonlyMap<string, string>;
  readonly cache: HarnessCache | undefined;
  readonly kept: Map<string, CachedFile>;
  readonly keptParents: Map<string, ParentContext>;
  /** Files the cache holds unchanged that changed in the window, and those that did not. */
  readonly fromCache: CachedFile[];
  readonly fromCacheOld: CachedFile[];
  /** Files the cache holds unchanged whose session a driver drove, summed apart to be relabeled. */
  readonly fromCacheDriven: DrivenCached[];
  readonly toRead: ToRead[];
  /**
   * The native session ids of successfully read files, for the stores that skip them. They stay in
   * memory: never in a Scan or the cache.
   */
  readonly ids: Set<string>;
  readonly idsWithSessions: Set<string>;
  /** Bytes of the files the cache holds unchanged, and of the parts of others it holds. */
  readonly cachedBytes: number;
  readonly tallies: Tally[];
}

/**
 * Lists one harness's transcript files changed since `since.listMs` and sorts them into those the
 * cache holds and those to read. Those that last changed before the window, `since.windowMs`,
 * count towards usage only.
 */
const planTranscripts = async (
  machine: MachineReader<unknown>,
  harness: string,
  place: Place,
  since: { listMs: number; windowMs: number },
  options: { tool: string; cacheDir: string | false; concurrency: number },
  driven: ReadonlyMap<string, string> | undefined,
): Promise<TranscriptPlan | undefined> => {
  const format = machine.transcripts;
  // An inventory-only harness: no transcripts to read, and no cache to open for it.
  if (!format || !machine.roots) return undefined;
  const [cache, allFiles] = await Promise.all([
    options.cacheDir === false
      ? undefined
      : openCache(options.cacheDir, harness, options.tool, format),
    transcriptFiles(machine.roots(place), format.threadFallback ? 0 : since.listMs),
  ]);
  const files = format.threadFallback
    ? allFiles.filter((file) => file.mtimeMs >= since.listMs)
    : allFiles;
  const kept = new Map<string, CachedFile>();
  const keptParents = new Map<string, ParentContext>();
  const listed = new Set<string>();
  const sidecarFacts: UsageAgentFact[] = [];
  const sidecar = format.sidecar;
  if (sidecar) {
    await eachLimited(files, options.concurrency, async ({ path }) => {
      const source = sidecar.path(path);
      if (!source) return;
      const info = await lstat(source).catch(() => undefined);
      if (!info?.isFile() || info.size > 64 * 1024) return;
      const text = await readFile(source, "utf8").catch(() => undefined);
      const fact = text === undefined ? undefined : sidecar.fact(path, text);
      if (fact) sidecarFacts.push(fact);
    });
  }
  if (format.threadFallback) {
    for (const file of allFiles) {
      const id = machine.sessionId?.(file.path);
      if (id !== undefined) listed.add(threadHash(id));
    }
  }
  // Every parent transcript's context, read at once: on a warm run most are a stat that matches
  // the cache's.
  const parents = new Map<string, ParentContext>();
  if (format.parent) {
    const parent = format.parent;
    const sources = new Set<string>();
    for (const file of files) {
      const source = parent.path(file.path);
      if (source) sources.add(source);
    }
    const contexts = new Map<string, { key?: string; context: ParentContext }>();
    await eachLimited([...sources], options.concurrency, async (source) => {
      const key = cache?.key(source);
      const prior = key === undefined ? undefined : cache?.getParent(key);
      const context = await readParentContext(source, parent, undefined, prior);
      contexts.set(source, { ...(key === undefined ? {} : { key }), context });
    });
    // In the order the files name them, so the cache is written the same way every run.
    for (const source of sources) {
      const { key, context } = contexts.get(source)!;
      parents.set(source, context);
      if (key !== undefined && context.stamp !== undefined) keptParents.set(key, context);
    }
  }
  const fromCache: CachedFile[] = [];
  const fromCacheOld: CachedFile[] = [];
  const fromCacheDriven: DrivenCached[] = [];
  const toRead: ToRead[] = [];
  const ids = new Set<string>();
  const idsWithSessions = new Set<string>();
  const drivenByThread = new Map([...(driven ?? [])].map(([id, via]) => [threadHash(id), via]));
  let cachedBytes = 0;
  for (const file of files) {
    const id = machine.sessionId?.(file.path);
    const via = id === undefined ? undefined : drivenVia(driven, id);
    const old = file.mtimeMs < since.windowMs;
    const key = cache?.key(file.path);
    const source = format.parent?.path(file.path);
    const parentContext = source ? parents.get(source) : undefined;
    const previous = key === undefined ? undefined : cache?.get(key);
    const cached =
      previous?.position.parentNamesHash === parentContext?.hash ? previous : undefined;
    const unchanged =
      cached?.size === file.size &&
      cached.mtimeMs === file.mtimeMs &&
      cached.ctimeMs === file.ctimeMs;
    if (cached && unchanged && !cached.hasTail) {
      if (id !== undefined) {
        ids.add(id);
        if (cached.tally.sessions.length) idsWithSessions.add(id);
      }
      kept.set(key!, cached);
      const fallback = format.threadFallback?.(cached.position.state, listed);
      const counted = fallback
        ? { ...cached, tally: fallbackThread(cached.tally, fallback) }
        : cached;
      if (via !== undefined) fromCacheDriven.push({ file: counted, old, via });
      else (old ? fromCacheOld : fromCache).push(counted);
      cachedBytes += file.size;
      continue;
    }
    // A file that changed without growing may have been rewritten before the cached position.
    const resume = cached && (unchanged || file.size > cached.size) ? cached : undefined;
    const from = resume ? Math.min(resume.position.offset, file.size) : 0;
    cachedBytes += from;
    toRead.push({
      file,
      ...(parentContext ? { parentContext } : {}),
      ...(id === undefined ? {} : { id }),
      bytes: file.size - from,
      old,
      ...(via === undefined ? {} : { via }),
      ...(key === undefined ? {} : { key }),
      ...(resume ? { resume } : {}),
    });
  }
  return {
    harness,
    format,
    listed,
    drivenByThread,
    cache,
    kept,
    keptParents,
    fromCache,
    fromCacheOld,
    fromCacheDriven,
    toRead,
    ids,
    idsWithSessions,
    cachedBytes,
    tallies: [],
    sidecar: sidecarFacts.length ? foldFacts(harness, sidecarFacts) : undefined,
  };
};

const cachedCount = (plan: TranscriptPlan) =>
  plan.fromCache.length + plan.fromCacheOld.length + plan.fromCacheDriven.length;

const fallbackThread = (tally: Tally, { from, to }: { from: string; to: string }): Tally => {
  const rekey = <Cell extends { id: string }>(cell: Cell): Cell =>
    cell.id === from ? { ...cell, id: to } : cell;
  const { usage } = tally;
  return {
    ...tally,
    ...(tally.spend ? { spend: tally.spend.map(rekey) } : {}),
    ...(usage
      ? {
          usage: {
            ...usage,
            ...(usage.threads ? { threads: usage.threads.map(rekey) } : {}),
            ...(usage.activity ? { activity: usage.activity.map(rekey) } : {}),
            ...(usage.agents ? { agents: usage.agents.map(rekey) } : {}),
            ...(usage.agentTree
              ? { agentTree: usage.agentTree.filter((node) => node.id !== from) }
              : {}),
          },
        }
      : {}),
  };
};

/**
 * The via a driver credits the session of a transcript with this id: the session's own, or, for
 * an id below it such as a Claude Code subagent's `<session id>/subagents/...`, its parent's.
 */
const drivenVia = (
  driven: ReadonlyMap<string, string> | undefined,
  id: string,
): string | undefined => {
  if (!driven?.size) return undefined;
  const slash = id.indexOf("/");
  return driven.get(id) ?? (slash > 0 ? driven.get(id.slice(0, slash)) : undefined);
};

/** Attribute undriven transcripts' subagent lanes to the driver of their Activity parent. */
const inheritActivityVia = (tally: Tally, drivenByThread: ReadonlyMap<string, string>): Tally => {
  const usage = tally.usage;
  if (!drivenByThread.size || !usage?.activity) return tally;
  const activity = usage.activity.map((cell) => {
    const via = cell.agent === undefined ? undefined : drivenByThread.get(cell.id);
    return via === undefined ? cell : { ...cell, via };
  });
  return { ...tally, usage: { ...usage, activity } };
};

/**
 * Reads every plan's files that the cache does not hold, largest first across harnesses, so the
 * last reads of a run are small ones. Each plan's tallies and kept entries are filled in.
 */
const readPlans = async (
  plans: readonly TranscriptPlan[],
  options: {
    concurrency: number;
    pool: TranscriptPool | undefined;
    place: Place;
    onProgress?: (progress: ScanProgress) => void;
  },
): Promise<void> => {
  const reads = plans
    .flatMap((plan) => plan.toRead.map((read) => ({ plan, ...read })))
    .sort((a, b) => b.bytes - a.bytes);
  const toReadBytes = reads.reduce((sum, read) => sum + read.bytes, 0);
  const progress = {
    done: plans.reduce((sum, plan) => sum + cachedCount(plan), 0),
    total: plans.reduce((sum, plan) => sum + cachedCount(plan) + plan.toRead.length, 0),
    doneBytes: plans.reduce((sum, plan) => sum + plan.cachedBytes, 0),
    totalBytes: 0,
  };
  progress.totalBytes = progress.doneBytes + toReadBytes;
  options.onProgress?.({ ...progress });

  const { pool } = options;
  const readOne = async ({
    plan,
    file,
    id,
    key,
    resume,
    bytes,
    old,
    via,
    parentContext,
  }: (typeof reads)[number]) => {
    try {
      const job: TranscriptJob = {
        harness: plan.harness,
        path: file.path,
        ...(resume ? { position: resume.position } : {}),
        ...(parentContext ? { parentContext } : {}),
        place: options.place,
      };
      const result = await (pool ? pool.read(job, bytes) : readTranscriptTally(plan.format, job));
      if (result === null) return;
      if (id !== undefined) plan.ids.add(id);
      const committed =
        result.resumed && resume ? sumTallies([resume.tally, result.fresh]) : result.fresh;
      if (id !== undefined && (committed.sessions.length || result.tail.sessions.length)) {
        plan.idsWithSessions.add(id);
      }
      const fallback = plan.format.threadFallback?.(result.position.state, plan.listed);
      // The cache keeps the transcript's own via; a driver's is the Scan's alone.
      const counted = [committed, result.tail].map((tally) => {
        const raw = old ? usageOnly(tally) : tally;
        const part = fallback ? fallbackThread(raw, fallback) : raw;
        return via === undefined
          ? inheritActivityVia(part, plan.drivenByThread)
          : relabelTally(part, via);
      });
      plan.tallies.push(...counted);
      if (key !== undefined) {
        plan.kept.set(key, {
          size: file.size,
          mtimeMs: file.mtimeMs,
          ctimeMs: file.ctimeMs,
          hasTail:
            result.tailFacts || (!file.path.endsWith(".zst") && result.position.offset < file.size),
          position: result.position,
          tally: committed,
        });
      }
    } finally {
      progress.done += 1;
      progress.doneBytes += bytes;
      options.onProgress?.({ ...progress });
    }
  };
  // The pool queues every read and starts each when a thread is free; this thread reads a few at once.
  if (pool) await Promise.all(reads.map(readOne));
  else await eachLimited(reads, options.concurrency, readOne);
};

const herePlace = (): Place => ({
  home: homedir(),
  env: process.env,
  cwd: process.cwd(),
  pathStyle: process.platform === "win32" ? "win32" : "posix",
});

const git = promisify(execFile);

const withGitRoots = async (place: Place): Promise<Place> => {
  if (!place.cwd || place.gitWorktree) return place;
  try {
    const { stdout } = await git(
      "git",
      ["rev-parse", "--path-format=absolute", "--show-toplevel", "--git-common-dir"],
      { cwd: place.cwd, timeout: 2000, windowsHide: true },
    );
    const [gitWorktree, common] = stdout.trimEnd().split(/\r?\n/u);
    if (!gitWorktree || !common) return place;
    const gitMainWorktree = common.endsWith("/.git") ? posix.dirname(common) : gitWorktree;
    return { ...place, gitWorktree, gitMainWorktree };
  } catch {
    return place;
  }
};

/**
 * Whether a harness is installed here, and the files of its sources. A harness with explicit
 * install roots must have one before it can claim shared files. Without explicit roots, only
 * transcript-capable harnesses may inventory files when the default home is missing.
 */
const harnessFiles = async (machine: MachineReader<unknown>, place: Place) => {
  const roots = machine.installRoots?.(place);
  const installed = roots
    ? (await Promise.all(roots.map(exists))).some(Boolean)
    : await exists(machine.home(place));
  const files =
    installed || (roots === undefined && machine.transcripts)
      ? await sourceFiles(machine.sources(place), place.home)
      : undefined;
  return { installed, files };
};

/**
 * What is installed on this machine for each harness with a `machine` reader, read as scanMachine
 * reads it, without any session: the Items of this machine's own disk, and no other machine's.
 */
export const machineItems = async (
  harnesses: readonly Harness[],
  place: Place = herePlace(),
): Promise<Item[]> => {
  const projectPlace = await withGitRoots(place);
  const lists = await Promise.all(
    harnesses.map(async ({ machine }) => {
      if (!machine) return [];
      const { files } = await harnessFiles(machine, projectPlace);
      return files ? machine.inventory(files, projectPlace) : [];
    }),
  );
  return lists.flat();
};

/** The worker pool a scan starts once its listings show enough to read, and what they showed. */
interface PoolState {
  pool: TranscriptPool | undefined;
  plannedFiles: number;
  plannedBytes: number;
}

/**
 * Grows the pool by a plan's reads. It starts once a listing shows enough to read, and grows by
 * each next one, so threads start while other harnesses are listed. Starting them before any
 * listing costs a small first run more than it saves a large one.
 */
const growPool = (
  state: PoolState,
  plan: TranscriptPlan,
  options: ScanMachineOptions,
  maxWorkers: number,
): void => {
  state.plannedFiles += plan.toRead.length;
  state.plannedBytes += plan.toRead.reduce((sum, read) => sum + read.bytes, 0);
  const size = workersFor(
    state.plannedFiles,
    state.plannedBytes,
    maxWorkers,
    options.minPooledBytes,
  );
  if (!options.worker || size < 1) return;
  state.pool ??= openTranscriptPool(options.worker);
  state.pool.grow(size);
};

interface MachineHarness {
  readonly harness: Harness;
  readonly machine: MachineReader<unknown>;
}

/** What is installed for one harness, and what its files say of its settings and projects. */
const inventoryOf = async ({ harness, machine }: MachineHarness, place: Place) => {
  const { installed, files } = await harnessFiles(machine, place);
  const [items, contextWindow, settings, projects] = files
    ? await Promise.all([
        machine.inventory(files, place),
        machine.contextWindow?.(files, place),
        machine.settings?.(files, place),
        machine.projects?.(files, place),
      ])
    : [[], undefined, undefined, undefined];
  return { harness, installed, items, contextWindow, settings, projects };
};

type Inventory = Awaited<ReturnType<typeof inventoryOf>>;

/**
 * Lists every harness's transcripts at once and calls `planned` with each plan. All settle before
 * any failure is thrown, so no listing opens the pool after the scan has closed it.
 */
const planAll = async (
  machines: readonly MachineHarness[],
  place: Place,
  since: { listMs: number; windowMs: number },
  options: { tool: string; cacheDir: string | false; concurrency: number },
  driven: DriversRead,
  planned: (plan: TranscriptPlan) => void,
): Promise<Map<string, TranscriptPlan>> => {
  const settled = await Promise.allSettled(
    machines.map(({ harness, machine }) =>
      planTranscripts(machine, harness.id, place, since, options, driven.ids.get(harness.id)).then(
        (plan) => {
          if (plan) planned(plan);
          return plan;
        },
      ),
    ),
  );
  const plans = new Map<string, TranscriptPlan>();
  for (const result of settled) {
    if (result.status === "rejected") throw result.reason;
    if (result.value) plans.set(result.value.harness, result.value);
  }
  return plans;
};

/** The tallies of the files a plan's cache holds unchanged, summed within the windows. */
const cachedTallies = (
  plan: TranscriptPlan,
  window: readonly [Day, Day],
  usageWindow: readonly [Day, Day],
): Tally[] => {
  const { cache } = plan;
  if (!cache) return [];
  const tallies: Tally[] = [];
  if (plan.fromCache.length)
    tallies.push(
      inheritActivityVia(cache.sum(plan.fromCache, window, usageWindow), plan.drivenByThread),
    );
  if (plan.fromCacheOld.length)
    tallies.push(
      inheritActivityVia(cache.sum(plan.fromCacheOld, false, usageWindow), plan.drivenByThread),
    );
  // Summed once per via and age, then relabeled.
  const groups = new Map<string, { via: string; old: boolean; files: CachedFile[] }>();
  for (const { file, old, via } of plan.fromCacheDriven) {
    const group = groups.get(`${old} ${via}`);
    if (group) group.files.push(file);
    else groups.set(`${old} ${via}`, { via, old, files: [file] });
  }
  for (const { via, old, files } of groups.values()) {
    tallies.push(relabelTally(cache.sum(files, old ? false : window, usageWindow), via));
  }
  return tallies;
};

/** One harness's part of the Scan: its Items, and its transcripts' and stores' tallies. */
const harnessPart = (
  { harness, installed, items, contextWindow, settings }: Inventory,
  plan: TranscriptPlan | undefined,
  stored: StoresRead,
  window: readonly [Day, Day],
  usageWindow: readonly [Day, Day],
): HarnessScan => {
  const tallies = plan ? [...plan.tallies, ...cachedTallies(plan, window, usageWindow)] : [];
  return {
    harness: harness.id,
    installed,
    signals: harness.signals,
    items,
    tally: sumTallies(plan?.sidecar ? [...tallies, plan.sidecar] : tallies, window, usageWindow),
    ...(contextWindow === undefined ? {} : { contextWindow }),
    ...(settings === undefined ? {} : { settings }),
    ...(stored.unread.has(harness.id) ? { unread: stored.unread.get(harness.id) } : {}),
    ...(stored.backfill.has(harness.id) ? { backfill: stored.backfill.get(harness.id) } : {}),
  };
};

/**
 * A row for each store no harness owns, only to say it could not be read. It is not installed, so
 * no sheet is made for it.
 */
const unownedParts = (parts: readonly HarnessScan[], stored: StoresRead): HarnessScan[] =>
  [...stored.unread]
    .filter(([harness]) => !parts.some((part) => part.harness === harness))
    .map(([harness, unread]) => ({
      harness,
      installed: false,
      signals: NO_SIGNALS,
      items: [],
      tally: EMPTY,
      unread,
    }));

/**
 * Scans this machine: for each harness with a `machine` reader, whether it is installed, what is
 * installed for it, the counters of its sessions that started in the last `days` days, and its
 * usage over the last `usageDays` days, or every day it has a record of. Only the cache directory
 * is written.
 */
export const scanMachine = async (options: ScanMachineOptions): Promise<Scan> => {
  const now = options.now ?? new Date();
  const place = await withGitRoots(options.place ?? herePlace());
  const cacheDir = options.cacheDir ?? defaultCacheDir(place);
  const maxWorkers = options.workers ?? availableParallelism() - 1;
  const { window, sinceMs } = scanWindow(now, options.days);
  const usage: { window: [Day, Day]; sinceMs: number } =
    options.usageDays === undefined
      ? { window: [dayOf(0), window[1]], sinceMs: 0 }
      : scanWindow(now, options.usageDays);
  const since = { listMs: Math.min(sinceMs, usage.sinceMs), windowMs: sinceMs };

  const state: PoolState = { pool: undefined, plannedFiles: 0, plannedBytes: 0 };
  const machines = options.harnesses.flatMap((harness) =>
    harness.machine ? [{ harness, machine: harness.machine }] : [],
  );
  const parts: HarnessScan[] = [];
  const hints: ProjectHint[] = [];
  let stored: StoresRead = { unread: new Map(), backfill: new Map() };
  let reaches = new Map<string, string[] | undefined>();
  try {
    // What is installed for every harness is read at once, beside the listing and the reads: it
    // waits on the disk, and once the stores are being read this thread is seldom free.
    const inventoried = Promise.all(machines.map((machine) => inventoryOf(machine, place)));
    // Awaited below; this only keeps a rejection before then from going unhandled.
    inventoried.catch(() => {});
    // The drivers' records are small and few, and the plans route by them, so they come first.
    const driven = await readDrivers(options.drivers ?? [], place, usage.sinceMs);
    const concurrency = options.concurrency ?? 16;
    const plans = await planAll(
      machines,
      place,
      since,
      { tool: options.tool, cacheDir, concurrency },
      driven,
      (plan) => growPool(state, plan, options, maxWorkers),
    );
    // Every harness's transcripts are read at once, while this thread reads what is installed.
    const reading = readPlans([...plans.values()], {
      concurrency,
      pool: state.pool,
      place,
      ...(options.onProgress ? { onProgress: options.onProgress } : {}),
    });
    const storesRead = reading.then(async () => {
      await state.pool?.close();
      const native = new Map([...plans].map(([harness, plan]) => [harness, plan.ids]));
      const withSessions = new Map(
        [...plans].map(([harness, plan]) => [harness, plan.idsWithSessions]),
      );
      return readStores(machines, options.stores ?? [], place, usage, native, withSessions, driven);
    });
    // Awaited below; this only keeps a rejection before then from going unhandled.
    storesRead.catch(() => {});

    // The cache is saved while the stores are read.
    const saved = reading.then(() =>
      Promise.all(
        [...plans.values()].flatMap(({ cache, kept, keptParents }) =>
          cache ? [cache.save(kept, keptParents)] : [],
        ),
      ),
    );
    // Awaited below; this only keeps a rejection before then from going unhandled.
    saved.catch(() => {});
    const inventories = await inventoried;
    for (const { projects } of inventories) hints.push(...(projects ?? []));
    // What removing each Item reaches, across every harness's Items, since one harness's folder
    // can hold or lead through another's. It is read while the stores are.
    reaches = reachesOf(
      inventories.flatMap(({ items }) => items.map((item) => item.path)),
      place.home,
    );

    stored = await storesRead;
    for (const inventory of inventories) {
      const plan = plans.get(inventory.harness.id);
      parts.push(harnessPart(inventory, plan, stored, window, usage.window));
    }
    // Files no longer listed, deleted or older than the usage window, leave the cache with their
    // counters.
    await saved;
    parts.push(...unownedParts(parts, stored));
  } finally {
    await state.pool?.close();
  }

  options.onTallies?.(parts, { pulls: stored.pulls ?? [] });
  const built = buildScan({
    tool: options.tool,
    machine: options.machine ?? hostname(),
    scannedAt: now.toISOString(),
    window,
    harnesses: parts.map((part) => ({
      ...part,
      items: part.items.map((item) => withReach(item, reaches)),
    })),
  });
  const summed = stored.usage && sumUsage(built.usage, stored.usage, usage.window);
  const scan = summed ? { ...built, usage: summed } : built;
  return recentActivity(resolveProjects(scan, hints, place), now);
};

/**
 * `scan` with the activity runs that end in the `ACTIVITY_SECONDS` before `now`, the types and
 * openers of the subagents they keep, and the subagents that opened those: the cache holds every
 * run, the Scan only the last days'.
 */
export const recentActivity = (scan: Scan, now: Date): Scan => {
  if (!scan.usage) return scan;
  const since = Math.floor(now.getTime() / 1000) - ACTIVITY_SECONDS;
  const { activity, agents, agentTree, ...usage } = scan.usage;
  const kept = (activity ?? []).flatMap((cell) => {
    const runs: number[] = [];
    for (let index = 0; index + 2 < cell.runs.length; index += 3) {
      if (cell.runs[index + 1]! >= since)
        runs.push(cell.runs[index]!, cell.runs[index + 1]!, cell.runs[index + 2]!);
    }
    return runs.length ? [{ ...cell, runs }] : [];
  });
  const lanes = new Set(kept.map((cell) => `${cell.harness} ${cell.id} ${cell.agent ?? ""}`));
  const metadata = retainUsageAgents(agents ?? [], agentTree ?? [], (each) =>
    lanes.has(`${each.harness} ${each.id} ${each.agent}`),
  );
  return {
    ...scan,
    usage: {
      ...usage,
      ...(kept.length ? { activity: kept } : {}),
      ...metadata,
    },
  };
};

const NO_SIGNALS = Object.fromEntries(SIGNALS.map((signal) => [signal, "none"])) as Record<
  Signal,
  Grade
>;
const EMPTY: Tally = { sessions: [], cells: [], versions: [] };

type Usage = NonNullable<Scan["usage"]>;

/**
 * What the drivers' records said: by harness, the via of each session id they name; the Facts of
 * each record, by the harness it ran; and the drivers whose records could not be listed, by the
 * id their Coverage row takes.
 */
interface DriversRead {
  readonly ids: Map<string, Map<string, string>>;
  readonly sessions: DrivenSession[];
  readonly unread: Map<string, string[]>;
}

const readDrivers = async (
  drivers: readonly SessionDriver[],
  place: Place,
  sinceMs: number,
): Promise<DriversRead> => {
  const reads = await Promise.all(
    drivers.map((driver) =>
      readDriver(driver, place, sinceMs).catch(() => ({ unread: true }) as const),
    ),
  );
  const read: DriversRead = { ids: new Map(), sessions: [], unread: new Map() };
  reads.forEach((each, index) => {
    const driver = drivers[index]!;
    if (!each) return;
    if (!("sessions" in each)) {
      read.unread.set(driver.harness, [...(read.unread.get(driver.harness) ?? []), driver.name]);
      return;
    }
    for (const session of each.sessions) {
      let ids = read.ids.get(session.harness);
      if (!ids) {
        ids = new Map();
        read.ids.set(session.harness, ids);
      }
      for (const id of session.ids) ids.set(id, session.via);
      read.sessions.push(session);
    }
  });
  return read;
};

/** What the stores said: their usage, the stores not read, and what each backfilled, by harness. */
interface StoresRead {
  readonly usage?: Usage;
  readonly pulls?: PullLink[];
  readonly unread: Map<string, string[]>;
  readonly backfill: Map<string, Backfill[]>;
}

/**
 * Reads every harness's stores and the unowned ones. A store's Facts count as usage only: its
 * sessions never become SessionCells, which the rules read as sessions that loaded a listing.
 * `listed` holds the native session ids of each harness whose transcripts this scan listed: a
 * store is given its `native` harness's, and its Facts about a harness it `supplies` count only
 * when that harness is there, so no session is counted from both its transcript and a store.
 * What a store adds to a harness it supplies is that harness's backfill; a supplying store that
 * cannot be read leaves that harness's usage incomplete, so it is unread there too. A store with a
 * `driven` harness is given the sessions the drivers recorded for it. A driver's Facts count only
 * for a harness none of `machines` reads the transcripts or stores of, which count it themselves;
 * a driver that cannot be read is unread on its own row.
 */
const readStores = async (
  machines: readonly MachineHarness[],
  extra: readonly MachineStore[],
  place: Place,
  usageWindow: { window: readonly [Day, Day]; sinceMs: number },
  listed: ReadonlyMap<string, ReadonlySet<string>>,
  withSessions: ReadonlyMap<string, ReadonlySet<string>>,
  driven: DriversRead,
): Promise<StoresRead> => {
  const [firstDay, lastDay] = usageWindow.window;
  const stores = [
    ...machines.flatMap(({ harness, machine }) =>
      (machine.stores?.(place) ?? []).map((store) => ({ harness: harness.id, store })),
    ),
    ...extra.map((store) => ({ harness: store.harness, store })),
  ];
  // Stores that read one JSON input share its parse.
  const documents: InputDocuments = new Map();
  const reads = await Promise.all(
    stores.map(({ store }) => {
      const native = store.kind === "sqlite" && store.native ? listed.get(store.native) : undefined;
      const ids =
        store.kind === "sqlite" && store.driven ? driven.ids.get(store.driven) : undefined;
      const drivenIds: DrivenId[] = [...(ids ?? [])].map(([id, via]) => ({ id, via }));
      return readStore(
        store,
        place,
        usageWindow.sinceMs,
        [...(native ?? [])],
        documents,
        drivenIds,
      ).catch(() => ({ unread: true }) as const);
    }),
  );
  const counters = new Accumulator();
  const unread = new Map(driven.unread);
  const backfill = new Map<string, Backfill[]>();
  const readHere = new Set(
    machines
      .filter(
        ({ machine }) =>
          (machine.transcripts !== undefined && machine.roots !== undefined) ||
          machine.stores !== undefined,
      )
      .map(({ harness }) => harness.id),
  );
  const accounted = new Map<string, Set<string>>();
  for (const { harness, ids, facts, fallback } of driven.sessions) {
    if (fallback === "missing-transcript") {
      if (!facts.length) continue;
      let seen = accounted.get(harness);
      if (!seen) {
        seen = new Set(withSessions.get(harness));
        accounted.set(harness, seen);
      }
      const already = ids.some((id) => seen.has(id));
      for (const id of ids) seen.add(id);
      if (already) continue;
    } else if (readHere.has(harness)) continue;
    for (const fact of facts) counters.fact(harness, fact);
  }
  reads.forEach((read, index) => {
    const { harness, store } = stores[index]!;
    if (!read) return;
    const supplies = new Set(store.kind === "sqlite" ? (store.supplies ?? []) : []);
    if (read.unread && !(store.kind === "sqlite" && store.titles)) {
      for (const about of new Set([harness, ...[...supplies].filter((id) => listed.has(id))]))
        unread.set(about, [...new Set([...(unread.get(about) ?? []), store.name])]);
    }
    if (!("facts" in read)) return;
    const added = new Map<string, Backfill>();
    for (const fact of read.facts) {
      const about = fact.harness ?? harness;
      if (supplies.has(about)) {
        if (!listed.has(about)) continue;
        if (fact.type !== "usage-title" && fact.day >= firstDay && fact.day <= lastDay) {
          const known = added.get(about);
          const sessions = fact.type === "usage-session" ? 1 : 0;
          added.set(
            about,
            known
              ? {
                  store: store.name,
                  firstDay: fact.day < known.firstDay ? fact.day : known.firstDay,
                  lastDay: fact.day > known.lastDay ? fact.day : known.lastDay,
                  sessions: known.sessions + sessions,
                }
              : { store: store.name, firstDay: fact.day, lastDay: fact.day, sessions },
          );
        }
      }
      counters.fact(about, fact);
    }
    for (const [about, each] of added) backfill.set(about, [...(backfill.get(about) ?? []), each]);
  });
  const usage = counters.usageResult();
  const pulls = counters.pullLinks();
  return {
    ...(usage ? { usage } : {}),
    ...(pulls.length ? { pulls } : {}),
    unread,
    backfill,
  };
};

/** The two Usages summed, keeping the days inside `usageWindow`. */
const sumUsage = (first: Usage | undefined, second: Usage, usageWindow: readonly [Day, Day]) => {
  const counters = new Accumulator(undefined, usageWindow);
  if (first) counters.usage(first);
  counters.usage(second);
  return counters.usageResult();
};

/**
 * The Scan with each usage cell's project named by its repository, where the disk or a harness's
 * hints tell it, and cells that then name the same project summed: worktrees of one repository
 * become one project. It runs on every Scan, after the cached tallies are summed, so a changed
 * remote or a deleted worktree resolves anew on the next run while the cache keeps the cwd keys.
 */
export const resolveProjects = (scan: Scan, hints: readonly ProjectHint[], place: Place): Scan => {
  if (!scan.usage) return scan;
  const resolve = createProjectResolver({ home: place.home, hints });
  const counters = new Accumulator();
  const { sessions, tokens, turns, skills, threads, activity, ...rest } = scan.usage;
  counters.usage({
    ...rest,
    sessions: sessions.map((cell) => ({ ...cell, project: resolve(cell.project) })),
    tokens: tokens.map((cell) => ({ ...cell, project: resolve(cell.project) })),
    ...(turns ? { turns: turns.map((cell) => ({ ...cell, project: resolve(cell.project) })) } : {}),
    ...(skills
      ? { skills: skills.map((cell) => ({ ...cell, project: resolve(cell.project) })) }
      : {}),
    ...(threads
      ? { threads: threads.map((cell) => ({ ...cell, project: resolve(cell.project) })) }
      : {}),
    ...(activity
      ? { activity: activity.map((cell) => ({ ...cell, project: resolve(cell.project) })) }
      : {}),
  });
  // A store names every thread it has, read or not: only the titles of counted threads stay.
  const usage = counters.usageResult({ onlyCountedTitles: true });
  if (usage) return { ...scan, usage };
  const { usage: _titlesAlone, ...withoutUsage } = scan;
  return withoutUsage;
};
