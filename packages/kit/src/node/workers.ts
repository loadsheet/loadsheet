import { isMainThread, parentPort, Worker } from "node:worker_threads";
import {
  foldFacts,
  type Fact,
  type Harness,
  type Place,
  type Tally,
  type TranscriptFormat,
} from "../index.ts";
import {
  readTranscript,
  type ParentContext,
  type ReadOptions,
  type ReadPosition,
} from "./reader.ts";
import type { MachineStore } from "./scan.ts";
import { readStores, type StoresRead, type StoresRequest } from "./scan-stores.ts";

/** One transcript file to read, from `position` when its guard still matches. */
export interface TranscriptJob {
  readonly harness: string;
  readonly path: string;
  readonly position?: ReadPosition;
  /** The machine the file is on, passed to every `parse`. */
  readonly place?: Place;
  readonly parentContext?: ParentContext;
}

/** The counters of one transcript file read from disk. */
export interface TranscriptRead {
  /** The counters of the complete lines read, from `position` when `resumed`, else from the start. */
  readonly fresh: Tally;
  /** Uncommitted counters, recomputed on the next read. */
  readonly tail: Tally;
  /** Whether the reader returned any uncommitted Facts. */
  readonly tailFacts: boolean;
  readonly position: ReadPosition;
  readonly resumed: boolean;
}

/**
 * Reads one transcript file and folds its Facts, from the job's position when its guard matches
 * and else in full. Returns null when the file cannot be read.
 */
export const readTranscriptTally = async (
  format: TranscriptFormat<unknown>,
  job: TranscriptJob,
  options?: ReadOptions,
): Promise<TranscriptRead | null> => {
  const placed = {
    ...options,
    ...(job.place && !options?.place ? { place: job.place } : {}),
    ...(job.parentContext ? { parentContext: job.parentContext } : {}),
  };
  let read = await readTranscript<unknown, Fact>(job.path, format, job.position, placed);
  if (read === null && job.position) {
    read = await readTranscript<unknown, Fact>(job.path, format, undefined, placed);
  }
  if (read === null) return null;
  return {
    fresh: foldFacts(job.harness, read.records),
    tail: foldFacts(job.harness, read.tail),
    tailFacts: read.tail.length > 0,
    position: read.position,
    resumed: read.resumed,
  };
};

type Request = { readonly id: number; readonly job: TranscriptJob };
type Response =
  | { readonly id: number; readonly read: TranscriptRead | null }
  | { readonly id: number; readonly error: string };

/** What a worker needs to read the session stores a request names: they hold functions, so they are looked up. */
export interface StoreLookup {
  readonly harness: (id: string) => Harness | undefined;
  /** The stores no harness owns, which `scanMachine`'s `stores` option may name. */
  readonly stores: readonly MachineStore[];
}

type StoresMessage = { readonly stores: StoresRequest };
type StoresResponse = { readonly read: StoresRead } | { readonly error: string };

/**
 * Serves `scanMachine`'s reads in a worker thread. The module passed as its `worker` option calls
 * it with the formats of the harnesses it may be asked to read, by harness id, and with where to
 * find the harnesses and stores it may be asked to read the stores of:
 *
 *   serveTranscripts((id) => findHarness(id)?.machine?.transcripts, { harness: findHarness, stores });
 */
export const serveTranscripts = (
  formatOf: (harness: string) => TranscriptFormat<unknown> | undefined,
  lookup?: StoreLookup,
): void => {
  if (isMainThread || !parentPort) throw new Error("serveTranscripts runs in a worker thread");
  const port = parentPort;
  port.on("message", async (message: Request | StoresMessage) => {
    if ("stores" in message) {
      let response: StoresResponse;
      try {
        if (!lookup) throw new Error("This worker reads no stores");
        const { machines, extra, place, usage, listed, withSessions, driven } = message.stores;
        const owned = machines.flatMap((id) => {
          const harness = lookup.harness(id);
          return harness?.machine ? [{ harness, machine: harness.machine }] : [];
        });
        const named = extra.flatMap(({ harness, name }) =>
          lookup.stores.filter((store) => store.harness === harness && store.name === name),
        );
        response = {
          read: await readStores(owned, named, place, usage, listed, withSessions, driven),
        };
      } catch (error) {
        response = { error: error instanceof Error ? error.message : String(error) };
      }
      port.postMessage(response);
      return;
    }
    const { id, job } = message;
    let response: Response;
    try {
      const format = formatOf(job.harness);
      if (!format) throw new Error(`No transcript format for ${job.harness}`);
      // A worker does nothing but read, so blocking reads cost it no other work.
      response = { id, read: await readTranscriptTally(format, job, { sync: true }) };
    } catch (error) {
      response = { id, error: error instanceof Error ? error.message : String(error) };
    }
    port.postMessage(response);
  });
};

/**
 * Reads transcripts on worker threads running a module that calls `serveTranscripts`. Reads wait
 * in one queue, largest first, and each goes to a thread with nothing to do, so the last reads of
 * a run are small ones and no thread finishes long before the others.
 */
export interface TranscriptPool {
  /** Threads started so far. */
  readonly size: number;
  /** Starts threads until there are `size`; reads queued before the first one wait for it. */
  grow(size: number): void;
  /** Reads `job`, which reads `bytes` from disk. */
  read(job: TranscriptJob, bytes: number): Promise<TranscriptRead | null>;
  close(): Promise<void>;
}

/**
 * Reads each thread holds at once: the next one waits in its message queue, so the thread starts
 * it as soon as the last ends instead of waiting on a message from this one. More would leave
 * reads queued behind a busy thread while another runs out.
 */
const READS_PER_WORKER = 2;

export const openTranscriptPool = (url: URL | string, size = 0): TranscriptPool => {
  type Queued = {
    readonly id: number;
    readonly job: TranscriptJob;
    readonly bytes: number;
    readonly resolve: (read: TranscriptRead | null) => void;
    readonly reject: (error: Error) => void;
  };
  type Slot = { readonly worker: Worker; readonly pending: Map<number, Queued> };
  const slots: Slot[] = [];
  const queue: Queued[] = [];
  let next = 0;
  let closed = false;
  let failure: Error | undefined;

  const comesFirst = (left: Queued, right: Queued) =>
    left.bytes > right.bytes || (left.bytes === right.bytes && left.id < right.id);

  const enqueue = (read: Queued) => {
    let index = queue.length;
    queue.push(read);
    while (index > 0) {
      const parent = (index - 1) >>> 1;
      if (!comesFirst(read, queue[parent]!)) break;
      queue[index] = queue[parent]!;
      index = parent;
    }
    queue[index] = read;
  };

  const dequeue = (): Queued => {
    const first = queue[0]!;
    const last = queue.pop()!;
    if (queue.length === 0) return first;
    let index = 0;
    for (;;) {
      const left = 2 * index + 1;
      if (left >= queue.length) break;
      const right = left + 1;
      const child = right < queue.length && comesFirst(queue[right]!, queue[left]!) ? right : left;
      if (!comesFirst(queue[child]!, last)) break;
      queue[index] = queue[child]!;
      index = child;
    }
    queue[index] = last;
    return first;
  };

  const dispatch = () => {
    if (closed || failure) return;
    while (queue.length) {
      let slot: Slot | undefined;
      for (const candidate of slots) {
        if (candidate.pending.size >= READS_PER_WORKER) continue;
        if (!slot || candidate.pending.size < slot.pending.size) slot = candidate;
        if (slot.pending.size === 0) break;
      }
      if (!slot) return;
      const largest = dequeue();
      const { id, job } = largest;
      slot.pending.set(id, largest);
      slot.worker.postMessage({ id, job } satisfies Request);
    }
  };

  const rejectReads = (error: Error) => {
    for (const { reject } of queue) reject(error);
    queue.length = 0;
    for (const { pending } of slots) {
      for (const { reject } of pending.values()) reject(error);
      pending.clear();
    }
  };

  const fail = (error: Error) => {
    if (closed || failure) return;
    failure = error;
    rejectReads(error);
  };

  const start = (): Slot => {
    const slot: Slot = { worker: new Worker(url), pending: new Map() };
    slot.worker.on("message", (response: Response) => {
      const waiting = slot.pending.get(response.id);
      if (!waiting) return;
      slot.pending.delete(response.id);
      if ("error" in response) waiting.reject(new Error(response.error));
      else waiting.resolve(response.read);
      dispatch();
    });
    slot.worker.on("error", fail);
    slot.worker.on("exit", (code) =>
      fail(new Error(`A transcript reader exited with code ${code}`)),
    );
    return slot;
  };

  const pool: TranscriptPool = {
    get size() {
      return slots.length;
    },
    grow: (size) => {
      if (closed || failure) return;
      while (slots.length < size) slots.push(start());
      dispatch();
    },
    read: (job, bytes) =>
      new Promise((resolve, reject) => {
        if (failure || closed) {
          reject(failure ?? new Error("The transcript readers are closed"));
          return;
        }
        enqueue({ id: next++, job, bytes, resolve, reject });
        dispatch();
      }),
    close: async () => {
      if (closed) return;
      closed = true;
      rejectReads(new Error("The transcript readers are closed"));
      await Promise.all(slots.map(({ worker }) => worker.terminate()));
    },
  };
  pool.grow(size);
  return pool;
};

/**
 * Reads the session stores in a worker thread running a module that calls `serveTranscripts` with a
 * `StoreLookup`, so the SQLite reads and the folding of their Facts do not hold this thread. The
 * thread ends with the read, or when `signal` aborts.
 */
export const readStoresInWorker = (
  url: URL | string,
  request: StoresRequest,
  signal: AbortSignal,
): Promise<StoresRead> =>
  new Promise((resolve, reject) => {
    const worker = new Worker(url);
    const stop = () => void worker.terminate();
    signal.addEventListener("abort", stop, { once: true });
    worker.once("message", (response: StoresResponse) => {
      signal.removeEventListener("abort", stop);
      void worker.terminate();
      if ("error" in response) reject(new Error(response.error));
      else resolve(response.read);
    });
    worker.once("error", reject);
    worker.once("exit", (code) => reject(new Error(`The store reader exited with code ${code}`)));
    // Place's environment may be a live process.env, which cannot be cloned.
    worker.postMessage({
      stores: { ...request, place: { ...request.place, env: { ...request.place.env } } },
    } satisfies StoresMessage);
  });
