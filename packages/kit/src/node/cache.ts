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
import type { Day } from "@loadsheet/schema";
import type { Tally, TranscriptFormat, UsageAgentFact } from "../index.ts";
import { isRecord } from "../helpers.ts";
import { Accumulator } from "../sum.ts";
import { Decoder, Malformed, StringTable } from "./cache-table.ts";
import {
  addTally,
  checkTally,
  decodeTally,
  encodeTally,
  openTally,
  retableTally,
  type EncodedTally,
} from "./cache-tally.ts";
import type { ParentContext, ReadPosition } from "./reader.ts";

/** The layout of a cache file; a change here starts every cache cold. */
const CACHE_LAYOUT = 26;

/** What the cache keeps for one transcript file. */
export interface CachedFile {
  /** The file's size, mtime and ctime when it was read, to skip a file that has not changed. */
  readonly size: number;
  readonly mtimeMs: number;
  readonly ctimeMs: number;
  /** Whether it has an unterminated line or provisional facts to recompute. */
  readonly hasTail: boolean;
  /** Whether the tally has sessions, known without decoding it. */
  readonly hasSessions: boolean;
  /** Where reading stopped, after the last complete line. */
  readonly position: ReadPosition;
  /** The counters of the lines before `position`. */
  readonly tally: Tally;
}

/** A transcript's sidecar file as last read: its stat stamp and the Fact it gave, if any. */
export interface SidecarEntry {
  readonly stamp: string;
  readonly fact?: UsageAgentFact;
}

/** One harness's cache: its files by key, valid for one tool version and transcript format. */
export interface HarnessCache {
  /** Hashes a transcript's absolute path into its key. */
  key(path: string): string;
  get(key: string): CachedFile | undefined;
  getParent(key: string): ParentContext | undefined;
  getSidecar(key: string): SidecarEntry | undefined;
  /**
   * The entry for a file just read, whose counters are encoded as a worker sends them (`openTally`):
   * `save` writes them as they are, and no Tally is built unless its `tally` is read.
   */
  keep(
    file: Omit<CachedFile, "tally" | "hasSessions">,
    tally: EncodedTally,
    strings: readonly string[],
  ): CachedFile;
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
    sidecars?: ReadonlyMap<string, SidecarEntry>,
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
  const parsed: unknown = JSON.parse(document.toString("utf8"));
  return parsed;
};

/** Changes with the transcript format, so a new format starts cold. */
const formatFingerprint = (format: TranscriptFormat<unknown>) => {
  return sha256(
    JSON.stringify([
      format.markers,
      format.initial(),
      format.parse.toString(),
      format.skip ? format.skip.toString() : null,
      format.parent?.markers,
      format.parent?.path.toString(),
      format.parent?.collect.toString(),
      ...(format.provisional ? [format.provisional.toString()] : []),
      ...(format.quick ? [format.quick.toString()] : []),
    ]),
  );
};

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
      // checkValue accepted every key as an index into the table.
      entries.push([strings[raw[index]]!, decodeValue(raw[index + 1], strings)]);
    }
    // fromEntries defines own properties, so a "__proto__" key stays data.
    return Object.fromEntries(entries);
  }
  if (isRecord(raw) && Array.isArray(raw.a))
    return raw.a.map((item: unknown) => decodeValue(item, strings));
  return raw;
};

/** An encoded value moved from one table to another, without decoding it. */
const retable = (raw: unknown, from: readonly string[], to: StringTable): unknown => {
  // checkValue accepted every string as an index into `from`.
  if (typeof raw === "number") return to.ref(from[raw]!);
  if (Array.isArray(raw)) return raw.map((item) => retable(item, from, to));
  if (isRecord(raw) && Array.isArray(raw.a))
    return { a: raw.a.map((item: unknown) => retable(item, from, to)) };
  return raw;
};

// A CachedFile encodes as [size, mtimeMs, ctimeMs, hasTail (0 or 1), offset, guardLength,
// guardHash, state, tally, parent hash?], and a parent's as the same with its parent hash or null
// and then its names, as indices.

const encodeFile = (
  file: CachedFile,
  state: unknown,
  tally: unknown,
  table: StringTable,
): unknown[] => {
  const { position } = file;
  const { parentNamesHash, names } = position;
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
    ...(names !== undefined
      ? [parentNamesHash ?? null, names.map((name) => table.ref(name))]
      : parentNamesHash === undefined
        ? []
        : [parentNamesHash]),
  ];
};

/** An entry as the cache file holds it, its state and tally decoded only when they are read. */
interface OpenedFile {
  readonly file: CachedFile;
  readonly state: unknown;
  readonly tally: EncodedTally;
}

const decodeFile = (raw: unknown, decoder: Decoder): OpenedFile => {
  if (!Array.isArray(raw) || raw.length < 9 || raw.length > 11) throw new Malformed();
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
    hash = null,
    rawNames,
  ] = raw;
  if (
    (hash === null && raw.length === 10) ||
    (hash !== null && (typeof hash !== "string" || !/^[\da-f]{64}$/u.test(hash)))
  ) {
    throw new Malformed();
  }
  if (rawNames !== undefined && !Array.isArray(rawNames)) throw new Malformed();
  const parentNamesHash: string | undefined = hash ?? undefined;
  const names: string[] | undefined = rawNames?.map((name: unknown) => decoder.text(name));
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
    hasSessions: encoded.sessions.flat.length > 0,
    position: {
      offset: decoder.count(offset),
      guardLength: decoder.count(guardLength),
      guardHash: decoder.count(guardHash),
      ...(parentNamesHash === undefined ? {} : { parentNamesHash }),
      ...(names === undefined ? {} : { names }),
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
  readonly sidecars?: Record<string, unknown>;
}

const readDocument = async (
  file: string,
  tool: string,
  fingerprint: string,
): Promise<Document | undefined> => {
  try {
    const stored = storedDocument(await readFile(file));
    if (isRecord(stored) && stored.tool === tool && stored.format === fingerprint) {
      const { salt, strings, files, parents, sidecars } = stored;
      if (
        typeof salt === "string" &&
        Array.isArray(strings) &&
        strings.every((text): text is string => typeof text === "string") &&
        isRecord(files) &&
        (parents === undefined || isRecord(parents)) &&
        (sidecars === undefined || isRecord(sidecars))
      )
        return {
          salt,
          strings,
          files,
          ...(parents === undefined ? {} : { parents }),
          ...(sidecars === undefined ? {} : { sidecars }),
        };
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
    const [stamp, hash, names]: unknown[] = entry;
    if (
      typeof stamp === "string" &&
      typeof hash === "string" &&
      /^[\da-f]{64}$/u.test(hash) &&
      Array.isArray(names) &&
      names.every((name): name is string => typeof name === "string")
    )
      parents.set(key, { stamp, hash, names: new Set(names) });
  }
  // A sidecar encodes as [stamp] or [stamp, threadId, agent, parent].
  const sidecars = new Map<string, SidecarEntry>();
  for (const [key, entry] of Object.entries(stored?.sidecars ?? {})) {
    if (!Array.isArray(entry) || (entry.length !== 1 && entry.length !== 4)) continue;
    const [stamp, threadId, agent, parent]: unknown[] = entry;
    if (typeof stamp !== "string") continue;
    if (entry.length === 1) sidecars.set(key, { stamp });
    else if ([threadId, agent, parent].every((id) => typeof id === "string"))
      sidecars.set(key, {
        stamp,
        fact: {
          type: "usage-agent",
          threadId: threadId as string,
          agent: agent as string,
          parent: parent as string,
        },
      });
  }
  const decoder = new Decoder(stored?.strings ?? []);
  const salt = stored?.salt;
  // A fresh salt per cold cache, so keys cannot be matched against a guessed path's hash.
  const keySalt = salt ?? randomBytes(16).toString("hex");

  /** Entries decoded by `get`, null when malformed. */
  const opened = new Map<string, CachedFile | null>();
  /** What the cache file holds for each CachedFile `get` returned, to sum and save it as it is. */
  const held = new WeakMap<CachedFile, OpenedFile>();
  /** The document's table, which the files read in this run are encoded into as they arrive. */
  const table = new StringTable();
  /** The tally `keep` encoded into `table` for each CachedFile it returned. */
  const kept = new WeakMap<CachedFile, unknown[]>();

  const unchanged = (next: ReadonlyMap<string, CachedFile>) => {
    if (salt === undefined || next.size !== entries.size) return false;
    for (const [key, entry] of next) if (opened.get(key) !== entry) return false;
    return true;
  };

  return {
    key: (path) => sha256(`${keySalt}\u0000${path}`),
    getParent: (key) => parents.get(key),
    getSidecar: (key) => sidecars.get(key),
    keep(file, tally, strings) {
      const raw = retableTally(tally, strings, table);
      let decoded: Tally | undefined;
      const entry: CachedFile = {
        ...file,
        hasSessions: tally.sessions.flat.length > 0,
        get tally() {
          decoded ??= decodeTally(openTally(raw, table.strings), table.strings);
          return decoded;
        },
      };
      kept.set(entry, raw);
      return entry;
    },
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
    async save(
      next,
      nextParents = new Map<string, ParentContext>(),
      nextSidecars = new Map<string, SidecarEntry>(),
    ) {
      if (
        unchanged(next) &&
        nextParents.size === parents.size &&
        [...nextParents].every(([key, context]) => parents.get(key) === context) &&
        nextSidecars.size === sidecars.size &&
        [...nextSidecars].every(([key, entry]) => sidecars.get(key) === entry)
      )
        return;
      const temporary = `${file}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`;
      try {
        const files: Record<string, unknown> = {};
        for (const [key, entry] of next) {
          const opened = held.get(entry);
          files[key] = opened
            ? encodeFile(
                entry,
                retable(opened.state, decoder.strings, table),
                retableTally(opened.tally, decoder.strings, table),
                table,
              )
            : encodeFile(
                entry,
                encodeValue(entry.position.state, table),
                kept.get(entry) ?? encodeTally(entry.tally, table),
                table,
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
          ...(nextSidecars.size === 0
            ? {}
            : {
                sidecars: Object.fromEntries(
                  [...nextSidecars].map(([key, { stamp, fact }]) => [
                    key,
                    fact ? [stamp, fact.threadId, fact.agent, fact.parent] : [stamp],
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
