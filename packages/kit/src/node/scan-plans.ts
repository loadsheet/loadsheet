// Each harness's transcript files sorted into those the cache holds and those to read, and the reads.
import { lstat, readFile } from "node:fs/promises";
import type { Day } from "@loadsheet/schema";
import {
  foldFacts,
  relabelTally,
  sumTallies,
  threadHash,
  type MachineReader,
  type Place,
  type Tally,
  type TranscriptFormat,
  type UsageAgentFact,
} from "../index.ts";
import { openCache, type CachedFile, type HarnessCache, type SidecarEntry } from "./cache.ts";
import {
  listTranscriptFiles,
  readParentContext,
  type ParentContext,
  type TranscriptFile,
} from "./reader.ts";
import type { ScanProgress } from "./scan.ts";
import { readTranscriptTally, type TranscriptJob, type TranscriptPool } from "./workers.ts";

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

/** Every transcript file under `roots` changed since `sinceMs`, each once. */
const transcriptFiles = async (
  roots: readonly string[],
  sinceMs: number,
  sidecar: TranscriptFormat<unknown>["sidecar"],
) => {
  const listed = await Promise.all(
    roots.map((root) =>
      listTranscriptFiles(root, sinceMs, sidecar && ((file) => sidecar.path(file))),
    ),
  );
  const files = new Map<string, TranscriptFile>();
  for (const { files: found } of listed) for (const file of found) files.set(file.path, file);
  return [...files.values()];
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
  ...(tally.threadTokens ? { threadTokens: tally.threadTokens } : {}),
  ...(tally.threadTools ? { threadTools: tally.threadTools } : {}),
  ...(tally.threadCompactions ? { threadCompactions: tally.threadCompactions } : {}),
  ...(tally.firsts ? { firsts: tally.firsts } : {}),
  ...(tally.wakes ? { wakes: tally.wakes } : {}),
});

/** One harness's transcript files: the cache, what it holds unchanged, and what to read. */
export interface TranscriptPlan {
  readonly harness: string;
  readonly format: TranscriptFormat<unknown>;
  readonly listed: ReadonlySet<string>;
  readonly sidecar: Tally | undefined;
  readonly drivenByThread: ReadonlyMap<string, string>;
  readonly cache: HarnessCache | undefined;
  readonly kept: Map<string, CachedFile>;
  readonly keptParents: Map<string, ParentContext>;
  readonly keptSidecars: Map<string, SidecarEntry>;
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
export const planTranscripts = async (
  machine: MachineReader<unknown>,
  harness: string,
  place: Place,
  since: { listMs: number; windowMs: number },
  options: { tool: string; cacheDir: string | false; concurrency: number },
  drivenIds: Promise<ReadonlyMap<string, string> | undefined>,
): Promise<TranscriptPlan | undefined> => {
  const format = machine.transcripts;
  // An inventory-only harness: no transcripts to read, and no cache to open for it.
  if (!format || !machine.roots) return undefined;
  const [cache, allFiles] = await Promise.all([
    options.cacheDir === false
      ? undefined
      : openCache(options.cacheDir, harness, options.tool, format),
    transcriptFiles(machine.roots(place), format.threadFallback ? 0 : since.listMs, format.sidecar),
  ]);
  const files = format.threadFallback
    ? allFiles.filter((file) => file.mtimeMs >= since.listMs)
    : allFiles;
  const kept = new Map<string, CachedFile>();
  const keptParents = new Map<string, ParentContext>();
  const listed = new Set<string>();
  const keptSidecars = new Map<string, SidecarEntry>();
  const sidecarFacts: UsageAgentFact[] = [];
  const sidecar = format.sidecar;
  if (sidecar) {
    // The listing saw which sidecars exist; one is read only when its stat stamp is not the cache's.
    const found = new Map<string, UsageAgentFact | undefined>();
    await eachLimited(
      files.filter((file) => file.hasSidecar),
      options.concurrency,
      async ({ path }) => {
        const source = sidecar.path(path)!;
        const info = await lstat(source).catch(() => undefined);
        if (!info?.isFile()) return;
        const key = cache?.key(path);
        const stamp = JSON.stringify([info.size, info.mtimeMs, info.ctimeMs]);
        const prior = key === undefined ? undefined : cache?.getSidecar(key);
        let entry: SidecarEntry;
        if (prior?.stamp === stamp) entry = prior;
        else {
          const text =
            info.size > 64 * 1024
              ? undefined
              : await readFile(source, "utf8").catch(() => undefined);
          const fact = text === undefined ? undefined : sidecar.fact(path, text);
          entry = { stamp, ...(fact ? { fact } : {}) };
        }
        if (key !== undefined) keptSidecars.set(key, entry);
        found.set(path, entry.fact);
      },
    );
    // In the order of the files, so the sum is the same every run.
    for (const { path } of files) {
      const fact = found.get(path);
      if (fact) sidecarFacts.push(fact);
    }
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
    const byPath = new Map(allFiles.map((file) => [file.path, file]));
    const contexts = new Map<string, { key?: string; context: ParentContext }>();
    await eachLimited([...sources], options.concurrency, async (source) => {
      const key = cache?.key(source);
      const prior = key === undefined ? undefined : cache?.getParent(key);
      const context = await readParentContext(source, parent, undefined, prior, byPath);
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
  const driven = await drivenIds;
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
    if (cached && key !== undefined && unchanged && !cached.hasTail) {
      if (id !== undefined) {
        ids.add(id);
        if (cached.hasSessions) idsWithSessions.add(id);
      }
      kept.set(key, cached);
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
    const resume =
      cached &&
      (unchanged || file.size > cached.size) &&
      format.canResume?.(cached.position.state) !== false
        ? cached
        : undefined;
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
    keptSidecars,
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
    ...(tally.threadTokens ? { threadTokens: tally.threadTokens.map(rekey) } : {}),
    ...(tally.threadTools ? { threadTools: tally.threadTools.map(rekey) } : {}),
    ...(tally.threadCompactions ? { threadCompactions: tally.threadCompactions.map(rekey) } : {}),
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
export const readPlans = async (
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
          hasSessions: committed.sessions.length > 0,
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

/** The tallies of the files a plan's cache holds unchanged, summed within the windows. */
export const cachedTallies = (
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
