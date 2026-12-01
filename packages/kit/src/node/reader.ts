// Ported from vite-hub/t3code apps/server/src/usage/usageTranscriptReader.ts
//
// MIT License
//
// Copyright (c) 2026 T3 Tools Inc.
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

import { createHash } from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { Transform } from "node:stream";
import * as NodeZlib from "node:zlib";
import type { LineBytes, Place, TranscriptParent } from "../index.ts";

export interface TranscriptFile {
  readonly path: string;
  readonly size: number;
  readonly mtimeMs: number;
  /** When the file or its metadata last changed, which a restored mtime does not hide. */
  readonly ctimeMs: number;
}

/** How to turn a transcript's lines into records. */
export interface LineFormat<State, Entry> {
  /** A line that contains none of these byte strings is skipped before it is decoded. */
  readonly markers: readonly [string, ...string[]];
  /** Plain JSON data; the reader copies it with structuredClone. */
  initial(): State;
  /**
   * True only when `parse` would return no records and leave `state` unchanged. Called before the
   * marker test and before the line is decoded; the line counts as read either way.
   */
  skip?(line: LineBytes, state: State): boolean;
  /**
   * May mutate `state`. A throw fails the whole read (null), so catch malformed lines inside.
   * `place` is the one the read was given. The splitter supplies the zero-based line index
   * from the start of this read, including skipped lines.
   */
  parse(
    line: string,
    state: State,
    place?: Place,
    parentNames?: ReadonlySet<string>,
    lineIndex?: number,
  ): readonly Entry[];
  provisional?(state: State): readonly Entry[];
  readonly parent?: TranscriptParent;
}

/** Resume only if the bytes before `offset` still hash to `guardHash`; a rewritten file is read in full. */
export interface ReadPosition {
  readonly offset: number;
  readonly guardLength: number;
  readonly guardHash: number;
  readonly state: unknown;
  readonly parentNamesHash?: string;
}

export interface ReadResult<Entry> {
  /** Records from complete lines. */
  readonly records: Entry[];
  /** Records from an unterminated last line or derived provisionally from the end state. */
  readonly tail: Entry[];
  readonly position: ReadPosition;
  readonly resumed: boolean;
  /** Complete lines longer than `maxLineBytes`, skipped without being decoded. */
  readonly skippedLines: number;
  /**
   * The file ends in a line longer than `maxLineBytes` with no newline, which was not decoded and
   * is not in `skippedLines`: a read resumed from `position` meets it again.
   */
  readonly skippedTail: boolean;
}

export interface ReadOptions {
  /** Longest line decoded, in bytes without its newline. Default 8 MB. */
  readonly maxLineBytes?: number;
  /** Bytes read from disk at a time. Default 256 KB. */
  readonly chunkBytes?: number;
  /**
   * Read a `.jsonl` file with blocking reads, for a worker thread where nothing else waits on the
   * event loop. A `.jsonl.zst` file is read through its stream either way. Default false.
   */
  readonly sync?: boolean;
  /** The machine the transcript is on, passed to every `parse`. */
  readonly place?: Place;
  readonly parentContext?: ParentContext;
  /**
   * Zero the read's buffer before it goes back to this thread's spare ones, so no byte of the file
   * stays in memory the read owned. For a read whose lines hold text the caller must not keep.
   * Default false.
   */
  readonly wipe?: boolean;
}

export interface ParentContext {
  readonly names: ReadonlySet<string>;
  readonly hash: string;
  readonly stamp?: string;
}

export const GUARD_LENGTH = 64;
export const MAX_LINE_BYTES = 8 * 1024 * 1024;
const CHUNK_BYTES = 256 * 1024;
const STAT_CONCURRENCY = 32;
const NEWLINE = 0x0a;
const CARRIAGE_RETURN = 0x0d;

function fnv1a(buffer: Buffer): number {
  let hash = 0x811c9dc5;
  for (let index = 0; index < buffer.length; index += 1) {
    hash ^= buffer[index]!;
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** Runs tasks given to it at most `limit` at a time, in the order they are given. */
const limiter = (limit: number) => {
  interface Waiter {
    resolve: () => void;
    next?: Waiter;
  }
  let active = 0;
  let first: Waiter | undefined;
  let last: Waiter | undefined;
  return async <T>(task: () => Promise<T>): Promise<T> => {
    if (active < limit) active += 1;
    else {
      await new Promise<void>((resolve) => {
        const waiter: Waiter = { resolve };
        if (last) last.next = waiter;
        else first = waiter;
        last = waiter;
      });
    }
    try {
      return await task();
    } finally {
      if (first) {
        const waiter = first;
        first = waiter.next;
        if (!first) last = undefined;
        waiter.resolve();
      } else active -= 1;
    }
  };
};

/**
 * Walks `root` for `.jsonl` and `.jsonl.zst` files modified at or after `sinceMs`, in readdir
 * order. Folders are listed and files stat'd while others are, at most STAT_CONCURRENCY at once.
 */
export async function listTranscriptFiles(
  root: string,
  sinceMs: number,
): Promise<{ files: TranscriptFile[]; failedPaths: number }> {
  let failedPaths = 0;
  const limited = limiter(STAT_CONCURRENCY);
  const statFile = async (path: string): Promise<TranscriptFile[]> => {
    try {
      const stats = await limited(() => NodeFSP.stat(path));
      if (stats.mtimeMs < sinceMs) return [];
      return [{ path, size: stats.size, mtimeMs: stats.mtimeMs, ctimeMs: stats.ctimeMs }];
    } catch (error) {
      // A file deleted between readdir and stat is gone, not failed.
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) {
        failedPaths += 1;
      }
      return [];
    }
  };
  const walk = async (dir: string): Promise<TranscriptFile[]> => {
    let entries;
    try {
      entries = await limited(() => NodeFSP.readdir(dir, { withFileTypes: true }));
    } catch {
      failedPaths += 1;
      return [];
    }
    const found = await Promise.all(
      entries.map(async (entry) => {
        const child = NodePath.join(dir, entry.name);
        if (entry.isDirectory()) return walk(child);
        if (entry.name.endsWith(".jsonl") || entry.name.endsWith(".jsonl.zst")) {
          return statFile(child);
        }
        return [];
      }),
    );
    return found.flat();
  };
  const files = await walk(root);
  return { files, failedPaths };
}

/** A zeroed buffer for the guard window before `position.offset`; undefined when it cannot be resumed from. */
function guardWindow(position: ReadPosition): Buffer | undefined {
  const { offset, guardLength } = position;
  if (!Number.isSafeInteger(offset) || offset <= 0) return undefined;
  if (guardLength !== Math.min(GUARD_LENGTH, offset)) return undefined;
  return Buffer.alloc(guardLength);
}

/**
 * Tests raw line bytes for any marker. The first is searched from the line's end, where Claude
 * Code writes `"entrypoint"`, so most of its lines pass without a copy. Only a line without it
 * meets the rest, as latin1 strings of their UTF-8 bytes, so one regex over a latin1 view matches
 * bytes exactly, without decoding the line.
 */
export function lineGate(markers: readonly [string, ...string[]]): (line: Buffer) => boolean {
  const [first, ...rest] = markers;
  const marker = Buffer.from(first);
  if (!rest.length) return (line) => line.lastIndexOf(marker) !== -1;
  const pattern = new RegExp(
    rest
      .map((marker) =>
        Buffer.from(marker)
          .toString("latin1")
          .replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
      )
      .join("|"),
  );
  return (line) => line.lastIndexOf(marker) !== -1 || pattern.test(line.toString("latin1"));
}

const gates = new WeakMap<LineFormat<unknown, unknown>, (line: Buffer) => boolean>();
const gateOf = (format: LineFormat<unknown, unknown>): ((line: Buffer) => boolean) => {
  let gate = gates.get(format);
  if (gate === undefined) gates.set(format, (gate = lineGate(format.markers)));
  return gate;
};

/** `includes` needles as bytes, so a search does not encode its string each time. */
const needles = new Map<string, Buffer>();
const MAX_NEEDLES = 256;

/** The line `skip` sees: one object per read, pointed at each line in turn. */
class LineView implements LineBytes {
  bytes: Buffer = Buffer.alloc(0);
  get length(): number {
    return this.bytes.length;
  }
  includes(ascii: string): boolean {
    let needle = needles.get(ascii);
    if (needle === undefined) {
      needle = Buffer.from(ascii);
      if (needles.size < MAX_NEEDLES) needles.set(ascii, needle);
    }
    return this.bytes.includes(needle);
  }
  slice(start: number, end?: number): string {
    return this.bytes.toString("latin1", start, end);
  }
}

/** This thread's read windows, reused from read to read. */
const spareWindows: Buffer[] = [];
/**
 * A window holds this many reads, so the unfinished line at its end moves to the front once every
 * few reads rather than after each one.
 */
const WINDOW_CHUNKS = 4;
/** A window grown past this by a long line is let go rather than kept for the next read. */
const KEPT_WINDOW_BYTES = 4 * 1024 * 1024;

const takeWindow = (bytes: number): Buffer => {
  const window = spareWindows.pop();
  return window !== undefined && window.length >= bytes ? window : Buffer.allocUnsafe(bytes);
};
const giveBack = (window: Buffer): void => {
  if (window.length <= KEPT_WINDOW_BYTES) spareWindows.push(window);
};

/**
 * Splits a file's bytes into lines and parses them. Bytes are read into its window after the
 * unfinished line, which moves only when the window runs out of room.
 */
class LineSplitter<State, Entry> {
  readonly records: Entry[] = [];
  skippedLines = 0;
  /** Where the line after the last complete one starts, in the file. */
  offset: number;
  readonly #format: LineFormat<State, Entry>;
  readonly #state: State;
  readonly #gate: (line: Buffer) => boolean;
  readonly #maxLineBytes: number;
  readonly #view = new LineView();
  #window: Buffer;
  /** Where the window's first byte is in the file. */
  #base: number;
  /** The unfinished line's bytes in the window. */
  #start = 0;
  #end = 0;
  /** The unfinished line is past `maxLineBytes`: its bytes are dropped and it counts at its newline. */
  #oversized = false;
  #lineIndex = 0;
  readonly #wipe: boolean;

  constructor(
    format: LineFormat<State, Entry>,
    state: State,
    start: number,
    maxLineBytes: number,
    chunkBytes: number,
    wipe = false,
  ) {
    this.#wipe = wipe;
    this.#format = format;
    this.#state = state;
    this.#gate = gateOf(format as LineFormat<unknown, unknown>);
    this.#maxLineBytes = maxLineBytes;
    this.#window = takeWindow(WINDOW_CHUNKS * chunkBytes);
    this.offset = start;
    this.#base = start;
  }

  /** Gives the window back for the next read on this thread. */
  close(): void {
    if (this.#wipe) this.#window.fill(0);
    giveBack(this.#window);
  }

  /**
   * Where to read up to `bytes` more bytes, as [buffer, offset, length] with length at least 1.
   * Moves the unfinished line to the window's front, or into a larger window, to make room.
   */
  room(bytes: number): [Buffer, number, number] {
    let window = this.#window;
    if (window.length - this.#end < bytes) {
      const held = this.#end - this.#start;
      if (held + bytes > window.length) {
        const grown = Buffer.allocUnsafe(Math.max(held + bytes, 2 * window.length));
        window.copy(grown, 0, this.#start, this.#end);
        if (this.#wipe) window.fill(0);
        this.#window = window = grown;
      } else if (held > 0) {
        window.copyWithin(0, this.#start, this.#end);
      }
      this.#base += this.#start;
      this.#start = 0;
      this.#end = held;
    }
    return [window, this.#end, Math.min(bytes, window.length - this.#end)];
  }

  /** Splits the `bytes` bytes just read where `room` said. */
  added(bytes: number): void {
    const from = this.#end;
    const end = (this.#end += bytes);
    const window = this.#window.subarray(0, end);
    let start = this.#start;
    // The unfinished line's bytes before `from` were searched when they were read.
    let newline = window.indexOf(NEWLINE, from);
    if (newline !== -1) {
      do {
        if (this.#oversized || newline - start > this.#maxLineBytes) this.skippedLines += 1;
        else this.#parse(window.subarray(start, newline));
        this.#lineIndex += 1;
        this.#oversized = false;
        start = newline + 1;
        newline = window.indexOf(NEWLINE, start);
      } while (newline !== -1);
      this.offset = this.#base + start;
    }
    if (end - start > this.#maxLineBytes) this.#oversized = true;
    this.#start = this.#oversized ? end : start;
  }

  /** Splits `chunk`, which may be reused once this returns. */
  push(chunk: Buffer): void {
    for (let at = 0; at < chunk.length;) {
      const [window, offset, length] = this.room(chunk.length - at);
      chunk.copy(window, offset, at, at + length);
      at += length;
      this.added(length);
    }
  }

  /**
   * Parses an unterminated last line into `tail`, against a copy of the state so the state
   * returned covers complete lines only. Adds provisional records from the resulting end state.
   */
  finish(): { tail: Entry[]; state: State; skippedTail: boolean } {
    const tail: Entry[] = [];
    const text =
      this.#oversized || this.#end === this.#start
        ? undefined
        : this.#decode(this.#window.subarray(this.#start, this.#end));
    const state = text === undefined ? this.#state : structuredClone(this.#state);
    if (text !== undefined) {
      for (const record of this.#format.parse(text, state, undefined, undefined, this.#lineIndex)) {
        tail.push(record);
      }
    }
    for (const record of this.#format.provisional?.(state) ?? []) tail.push(record);
    return { tail, state: this.#state, skippedTail: this.#oversized };
  }

  /** The line's text without its carriage return, or undefined when `skip` or the gate drops it. */
  #decode(line: Buffer): string | undefined {
    const content =
      line.length > 0 && line[line.length - 1] === CARRIAGE_RETURN ? line.subarray(0, -1) : line;
    if (this.#format.skip !== undefined) {
      this.#view.bytes = content;
      if (this.#format.skip(this.#view, this.#state)) return undefined;
    }
    if (!this.#gate(content)) return undefined;
    return content.toString("utf8");
  }

  #parse(line: Buffer): void {
    const text = this.#decode(line);
    if (text === undefined) return;
    for (const record of this.#format.parse(
      text,
      this.#state,
      undefined,
      undefined,
      this.#lineIndex,
    )) {
      this.records.push(record);
    }
  }
}

type ZstdDecompress = () => Transform & { readonly bytesWritten: number };

/** `zlib.createZstdDecompress` landed in Node 22.15 and 23.8; older runtimes cannot read `.zst`. */
const createZstdDecompress = (NodeZlib as { createZstdDecompress?: ZstdDecompress })
  .createZstdDecompress;

/** One zstd decoder, and what its events said since: `wake` runs on each of them. */
function openZstdDecoder() {
  const decoder = createZstdDecompress!();
  const state = {
    decoder,
    ended: false,
    failure: undefined as unknown,
    wake: (): void => undefined,
  };
  decoder.on("readable", () => state.wake());
  decoder.on("end", () => {
    state.ended = true;
    state.wake();
  });
  decoder.on("error", (error: unknown) => {
    state.failure ??= error;
    state.wake();
  });
  return state;
}

const ZSTD_MAGIC = 0xfd2fb528;
/** The first of the sixteen magic numbers a skippable frame may start with. */
const ZSTD_SKIPPABLE_MAGIC = 0x184d2a50;

/**
 * Follows a zstd stream's frames and blocks without decoding them, to tell whether the stream
 * stops where a frame does. Node 24's decoder throws on a frame cut short; Node 22's ends as if
 * the frame were whole. The layout is RFC 8878, section 3.1.
 */
function zstdFrameTracker() {
  type Field = "magic" | "descriptor" | "skippable" | "block" | "unknown";
  const bytes = Buffer.alloc(4);
  let field: Field = "magic";
  let want = 4;
  let have = 0;
  /** Bytes to pass over before the field starts. */
  let skip = 0;
  let checksum = 0;
  let frames = 0;
  const expect = (next: Field, size: number, after: number) => {
    field = next;
    want = size;
    have = 0;
    skip = after;
  };
  const read = () => {
    if (field === "magic") {
      const magic = bytes.readUInt32LE(0);
      if (magic === ZSTD_MAGIC) expect("descriptor", 1, 0);
      else if (magic >>> 4 === ZSTD_SKIPPABLE_MAGIC >>> 4) expect("skippable", 4, 0);
      else return expect("unknown", 0, 0);
      frames += 1;
    } else if (field === "skippable") {
      expect("magic", 4, bytes.readUInt32LE(0));
    } else if (field === "descriptor") {
      const descriptor = bytes[0]!;
      const singleSegment = (descriptor >> 5) & 1;
      const contentSize = descriptor >> 6 === 0 ? singleSegment : 1 << (descriptor >> 6);
      const dictionaryId = [0, 1, 2, 4][descriptor & 3]!;
      checksum = (descriptor >> 2) & 1 ? 4 : 0;
      expect("block", 3, (singleSegment ? 0 : 1) + dictionaryId + contentSize);
    } else {
      const header = bytes.readUIntLE(0, 3);
      const type = (header >> 1) & 3;
      if (type === 3) return expect("unknown", 0, 0);
      // A run-length block stores its one byte, whatever size it decodes to.
      const stored = type === 1 ? 1 : header >> 3;
      if (header & 1) expect("magic", 4, stored + checksum);
      else expect("block", 3, stored);
    }
  };
  return {
    write(chunk: Buffer) {
      let at = 0;
      while (at < chunk.length && field !== "unknown") {
        const passed = Math.min(skip, chunk.length - at);
        skip -= passed;
        at += passed;
        const taken = Math.min(want - have, chunk.length - at);
        chunk.copy(bytes, have, at, at + taken);
        have += taken;
        at += taken;
        if (skip === 0 && have === want) read();
      }
    },
    /** At least one frame, and nothing after the last one's end. */
    whole: () => field === "magic" && have === 0 && skip === 0 && frames > 0,
  };
}

/**
 * Decodes every frame of a zstd stream, reading the output as it comes so the decoder never
 * holds more than its own buffer. Node's decoder closes when a frame ends inside a chunk and
 * drops the rest of that chunk, so the rest goes to a new decoder. Throws on a stream that is
 * empty or stops inside a frame.
 */
async function* zstdFrames(input: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
  const tracker = zstdFrameTracker();
  let current = openZstdDecoder();
  async function* decodedUntil(reached: () => boolean): AsyncGenerator<Buffer> {
    for (;;) {
      if (current.failure !== undefined) throw current.failure;
      const piece = current.decoder.read() as Buffer | null;
      if (piece !== null) yield piece;
      else if (reached()) return;
      else await new Promise<void>((resolve) => (current.wake = resolve));
    }
  }
  try {
    for await (const chunk of input) {
      tracker.write(chunk);
      let rest = chunk;
      while (rest.length > 0) {
        const { decoder } = current;
        const before = decoder.bytesWritten;
        let written = false;
        decoder.write(rest, () => {
          written = true;
          current.wake();
        });
        yield* decodedUntil(() => written);
        const used = decoder.bytesWritten - before;
        if (used === 0) throw new Error("the zstd decoder read nothing");
        rest = rest.subarray(used);
        if (rest.length > 0) {
          yield* decodedUntil(() => current.ended);
          decoder.destroy();
          current = openZstdDecoder();
        }
      }
    }
    if (!tracker.whole()) throw new Error("the zstd stream is empty or stops inside a frame");
    current.decoder.end();
    yield* decodedUntil(() => current.ended);
  } finally {
    current.decoder.destroy();
  }
}

/**
 * Reads a JSONL transcript from `resumeFrom` when its guard still matches, else from the start.
 * `.jsonl.zst` files are read in full each time. Returns null when the file cannot be read.
 */
export async function readTranscript<State, Entry>(
  path: string,
  format: LineFormat<State, Entry>,
  resumeFrom?: ReadPosition,
  options?: ReadOptions,
): Promise<ReadResult<Entry> | null> {
  const maxLineBytes = options?.maxLineBytes ?? MAX_LINE_BYTES;
  const chunkBytes = options?.chunkBytes ?? CHUNK_BYTES;
  const wipe = options?.wipe === true;
  const parent = format.parent;
  const source = parent?.path(path);
  const context =
    options?.parentContext ??
    (source && parent ? await readParentContext(source, parent, options) : undefined);
  const names = context?.names;
  const parentNamesHash = context?.hash;
  const resume = resumeFrom?.parentNamesHash === parentNamesHash ? resumeFrom : undefined;
  const lines = options?.place || names ? placed(format, options?.place, names) : format;
  const result = path.endsWith(".jsonl.zst")
    ? await readCompressed(path, lines, maxLineBytes, chunkBytes, wipe)
    : options?.sync
      ? readPlainSync(path, lines, resume, maxLineBytes, chunkBytes, wipe)
      : await readPlain(path, lines, resume, maxLineBytes, chunkBytes, wipe);
  if (!result || parentNamesHash === undefined) return result;
  return { ...result, position: { ...result.position, parentNamesHash } };
}

/** The parent's ordinary or compressed transcript, including when it is outside the scan window. */
const parentTranscript = async (source: string): Promise<TranscriptFile | undefined> => {
  for (const path of [source, `${source}.zst`]) {
    const info = await NodeFSP.lstat(path).catch(() => undefined);
    if (info?.isFile())
      return { path, size: info.size, mtimeMs: info.mtimeMs, ctimeMs: info.ctimeMs };
  }
  return undefined;
};

export const readParentContext = async (
  source: string,
  parent: TranscriptParent,
  options?: ReadOptions,
  previous?: ParentContext,
): Promise<ParentContext> => {
  const metadata = await parentTranscript(source);
  const stamp =
    metadata &&
    JSON.stringify([metadata.path !== source, metadata.size, metadata.mtimeMs, metadata.ctimeMs]);
  if (stamp !== undefined && stamp === previous?.stamp) return previous;
  const names = new Set<string>();
  const collector: LineFormat<null, never> = {
    markers: parent.markers,
    initial: () => null,
    parse(line) {
      parent.collect(line, names);
      return [];
    },
  };
  const read = metadata && (await readTranscript(metadata.path, collector, undefined, options));
  if (!read) names.clear();
  const hash = createHash("sha256")
    .update(JSON.stringify([...names].sort()))
    .digest("hex");
  return { names, hash, ...(read && stamp !== undefined ? { stamp } : {}) };
};

const placed = <State, Entry>(
  format: LineFormat<State, Entry>,
  place: Place | undefined,
  parentNames: ReadonlySet<string> | undefined,
): LineFormat<State, Entry> => ({
  markers: format.markers,
  initial: () => format.initial(),
  ...(format.skip ? { skip: (line: LineBytes, state: State) => format.skip!(line, state) } : {}),
  parse: (line, state, _place, _parentNames, lineIndex) =>
    format.parse(line, state, place, parentNames, lineIndex),
  ...(format.provisional ? { provisional: (state: State) => format.provisional!(state) } : {}),
});

/** The state to start from: the resumed position's, or the format's initial one, copied either way. */
const startState = <State>(format: LineFormat<State, unknown>, resumeFrom?: ReadPosition): State =>
  structuredClone(resumeFrom === undefined ? format.initial() : (resumeFrom.state as State));

const plainResult = <State, Entry>(
  lines: LineSplitter<State, Entry>,
  resumed: boolean,
  guardHash: number,
): ReadResult<Entry> => {
  const { tail, state, skippedTail } = lines.finish();
  const { offset } = lines;
  return {
    records: lines.records,
    tail,
    position: { offset, guardLength: Math.min(GUARD_LENGTH, offset), guardHash, state },
    resumed,
    skippedLines: lines.skippedLines,
    skippedTail,
  };
};

/** Reads with blocking calls into this thread's reused windows, so nothing yields until it returns. */
function readPlainSync<State, Entry>(
  path: string,
  format: LineFormat<State, Entry>,
  resumeFrom: ReadPosition | undefined,
  maxLineBytes: number,
  chunkBytes: number,
  wipe: boolean,
): ReadResult<Entry> | null {
  let fd: number;
  try {
    fd = NodeFS.openSync(path, "r");
  } catch {
    return null;
  }
  let lines: LineSplitter<State, Entry> | undefined;
  try {
    const window = resumeFrom && guardWindow(resumeFrom);
    const resumed =
      window !== undefined &&
      NodeFS.readSync(fd, window, 0, window.length, resumeFrom!.offset - window.length) ===
        window.length &&
      fnv1a(window) === resumeFrom!.guardHash;
    const start = resumed ? resumeFrom!.offset : 0;
    const state = startState(format, resumed ? resumeFrom : undefined);
    lines = new LineSplitter(format, state, start, maxLineBytes, chunkBytes, wipe);
    for (let at = start; ;) {
      const [buffer, offset, length] = lines.room(chunkBytes);
      const bytesRead = NodeFS.readSync(fd, buffer, offset, length, at);
      if (bytesRead === 0) break;
      at += bytesRead;
      lines.added(bytesRead);
    }
    const guard = Buffer.alloc(Math.min(GUARD_LENGTH, lines.offset));
    if (guard.length > 0) NodeFS.readSync(fd, guard, 0, guard.length, lines.offset - guard.length);
    return plainResult(lines, resumed, guard.length > 0 ? fnv1a(guard) : 0);
  } catch {
    return null;
  } finally {
    lines?.close();
    NodeFS.closeSync(fd);
  }
}

async function readPlain<State, Entry>(
  path: string,
  format: LineFormat<State, Entry>,
  resumeFrom: ReadPosition | undefined,
  maxLineBytes: number,
  chunkBytes: number,
  wipe: boolean,
): Promise<ReadResult<Entry> | null> {
  let handle: NodeFSP.FileHandle;
  try {
    handle = await NodeFSP.open(path, "r");
  } catch {
    return null;
  }
  let lines: LineSplitter<State, Entry> | undefined;
  try {
    const window = resumeFrom && guardWindow(resumeFrom);
    const resumed =
      window !== undefined &&
      (await handle.read(window, 0, window.length, resumeFrom!.offset - window.length))
        .bytesRead === window.length &&
      fnv1a(window) === resumeFrom!.guardHash;
    const start = resumed ? resumeFrom!.offset : 0;
    const state = startState(format, resumed ? resumeFrom : undefined);
    lines = new LineSplitter(format, state, start, maxLineBytes, chunkBytes, wipe);
    for (let at = start; ;) {
      const [buffer, offset, length] = lines.room(chunkBytes);
      const { bytesRead } = await handle.read(buffer, offset, length, at);
      if (bytesRead === 0) break;
      at += bytesRead;
      lines.added(bytesRead);
    }
    const guard = Buffer.alloc(Math.min(GUARD_LENGTH, lines.offset));
    if (guard.length > 0) await handle.read(guard, 0, guard.length, lines.offset - guard.length);
    return plainResult(lines, resumed, guard.length > 0 ? fnv1a(guard) : 0);
  } catch {
    return null;
  } finally {
    lines?.close();
    await handle.close().catch(() => undefined);
  }
}

/** Reads a `.jsonl.zst` file in full through its decoder; its position is never resumed from. */
async function readCompressed<State, Entry>(
  path: string,
  format: LineFormat<State, Entry>,
  maxLineBytes: number,
  chunkBytes: number,
  wipe: boolean,
): Promise<ReadResult<Entry> | null> {
  if (createZstdDecompress === undefined) return null;
  let handle: NodeFSP.FileHandle;
  try {
    handle = await NodeFSP.open(path, "r");
  } catch {
    return null;
  }
  let lines: LineSplitter<State, Entry> | undefined;
  try {
    lines = new LineSplitter(format, startState(format), 0, maxLineBytes, chunkBytes, wipe);
    const input = handle.createReadStream({ autoClose: false, highWaterMark: chunkBytes });
    for await (const chunk of zstdFrames(input)) lines.push(chunk);
    const { tail, state, skippedTail } = lines.finish();
    return {
      records: lines.records,
      tail,
      position: { offset: 0, guardLength: 0, guardHash: 0, state },
      resumed: false,
      skippedLines: lines.skippedLines,
      skippedTail,
    };
  } catch {
    return null;
  } finally {
    lines?.close();
    await handle.close().catch(() => undefined);
  }
}
