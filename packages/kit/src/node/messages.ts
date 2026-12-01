// `@loadsheet/kit/messages`: the walk that hands a session's messages to the local program that
// called it, and the types its readers are written against. An entry of its own: the kit's root and
// `@loadsheet/kit/node` export none of it, so the scan, its worker and the CLI cannot reach it, and
// `vp lint` refuses the import there. It reads on this thread, through no cache, and writes no file.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import type { Place } from "../index.ts";
import type {
  Message,
  MessageContext,
  MessageFormat,
  MessageLine,
  MessagesSummary,
  SessionMessages,
} from "../messages.ts";
import { readTranscript, type LineFormat } from "./reader.ts";

export type * from "../messages.ts";

/** @experimental */
export interface ReadMessagesOptions {
  /** The machine to read: its home and environment, as a scan takes them. */
  readonly place: Place;
  /** The readers to walk with, such as `claudeMessages` from `@loadsheet/harnesses/messages`. */
  readonly formats: readonly MessageFormat[];
  /** The window's start: a message written at this instant is in. */
  readonly since: Date | number;
  /** The window's end: a message written at this instant is out. Default: when the walk starts. */
  readonly until?: Date | number;
}

const UNKNOWN = "unknown";

const isGone = (error: unknown): boolean =>
  error instanceof Error && "code" in error && error.code === "ENOENT";

/**
 * The `.jsonl` and `.jsonl.zst` files under `dir` last written at or after `since`. A folder or a
 * file that is gone holds nothing; one that cannot be listed or stat'd throws, naming its path.
 */
const listFiles = async (dir: string, since: number, found: Set<string>): Promise<void> => {
  let entries;
  try {
    entries = await NodeFSP.readdir(dir, { withFileTypes: true });
  } catch (cause) {
    if (isGone(cause)) return;
    throw new Error(`readMessages: cannot list ${dir}`, { cause });
  }
  for (const entry of entries) {
    const path = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) await listFiles(path, since, found);
    else if (entry.name.endsWith(".jsonl") || entry.name.endsWith(".jsonl.zst")) {
      let stats;
      try {
        stats = await NodeFSP.stat(path);
      } catch (cause) {
        if (isGone(cause)) continue;
        throw new Error(`readMessages: cannot read ${path}`, { cause });
      }
      // A file last written before the window holds no message in it.
      if (stats.mtimeMs >= since) found.add(path);
    }
  }
};

/** Whether `path` is still there, when a read of it failed. */
const exists = async (path: string): Promise<boolean> => {
  try {
    await NodeFSP.stat(path);
    return true;
  } catch (error) {
    return !isGone(error);
  }
};

/**
 * Reads the messages written in `[since, until)` from the transcripts of each format, and yields
 * them one session at a time, with the last text the agent wrote in the window. A subagent's
 * conversation is a session of its own, marked `child`.
 *
 * What it returns is the text of prompts, notifications, agent replies, and a subagent's brief
 * and result. It is handed to the caller in memory and kept nowhere: the walk reads in this
 * process, with no worker and no cache, writes no file, and zeroes its read buffer after each
 * file. What the caller does with the text is the caller's to answer for. No loadsheet command
 * calls this.
 *
 * **The window is on each line's own timestamp, and two back-to-back windows can miss a line.**
 * loadsheet stores no cursor; the caller keeps its own mark. A harness stamps a line before it
 * writes it, sometimes minutes before, so each of these is in neither `[a, b)` nor `[b, c)`:
 *
 * - a line stamped before `b` that reaches the disk after the first walk read its file;
 * - a file created after the first walk listed its folder, holding lines stamped before `b`;
 * - a last line half-written at the first walk, which skips it, and completed later.
 *
 * So a caller that must not lose a message overlaps its windows: it starts each walk some time
 * before its mark, by as much as it judges a harness may write late, and drops the messages whose
 * `id` it has already seen. Every message and reply has an `id` that is the same in every walk.
 * A line with no timestamp is in no window, however the windows are laid.
 *
 * **A read that fails throws; it never looks like an empty window.** A root that does not exist
 * holds nothing, and so does a file deleted during the walk. A root or folder that cannot be
 * listed, or a listed file that is still there and cannot be read, makes the walk throw an error
 * that names the path and nothing of its content. The caller moves its mark forward only when the
 * walk returns normally. What it returns then is a `MessagesSummary`: `skippedLines` counts lines
 * too long to decode, which `for await` does not show, so a caller that cares reads the
 * generator's last `value`.
 *
 * @experimental The shape may change in any release while it is used by one program.
 */
export async function* readMessages(
  options: ReadMessagesOptions,
): AsyncGenerator<SessionMessages, MessagesSummary, undefined> {
  const since = Number(options.since);
  const until = options.until === undefined ? Date.now() : Number(options.until);
  if (Number.isNaN(since) || Number.isNaN(until)) {
    throw new TypeError("readMessages: since and until must be valid times");
  }
  let files = 0;
  let skippedLines = 0;
  for (const format of options.formats) {
    const paths = new Set<string>();
    for (const root of format.roots(options.place)) await listFiles(root, since, paths);
    for (const path of [...paths].sort()) {
      const source = format.fromPath?.(path);
      const context: MessageContext = {
        place: options.place,
        ...(source === undefined ? {} : { source }),
      };
      const lineFormat: LineFormat<unknown, MessageLine> = {
        markers: format.markers,
        initial: () => format.initial(),
        parse: (line, state) => format.parse(line, state, context),
      };
      const read = await readTranscript(path, lineFormat, undefined, { wipe: true });
      if (!read) {
        if (await exists(path)) throw new Error(`readMessages: cannot read ${path}`);
        continue;
      }
      files += 1;
      skippedLines += read.skippedLines;
      const sessions = new Map<
        string,
        { -readonly [K in keyof SessionMessages]: SessionMessages[K] } & { messages: Message[] }
      >();
      // An unterminated last line that parses is whole; one that does not gives no record.
      for (const line of [...read.records, ...read.tail]) {
        const said = line.message ?? line.reply;
        if (said === undefined || !(said.at >= since && said.at < until)) continue;
        const { child } = line;
        const thread = line.thread ?? UNKNOWN;
        const agent = child ? line.agent : undefined;
        const key = JSON.stringify([child, thread, agent]);
        let session = sessions.get(key);
        if (session === undefined) {
          session = {
            harness: format.harness,
            via: line.via,
            project: line.project,
            child,
            thread,
            ...(agent === undefined ? {} : { agent }),
            messages: [],
          };
          sessions.set(key, session);
        }
        if (line.message !== undefined) session.messages.push(line.message);
        else if (line.reply !== undefined) session.lastReply = line.reply;
      }
      yield* sessions.values();
    }
  }
  return { files, skippedLines };
}
