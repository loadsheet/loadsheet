// The walk that hands a session's messages to the local program that called it. It reads on this
// thread, through no cache, and writes no file. Nothing in the scan imports it.
import type {
  Message,
  MessageFormat,
  MessageLine,
  Place,
  Reply,
  SessionMessages,
} from "../index.ts";
import { listTranscriptFiles, readTranscript } from "./reader.ts";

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

/**
 * Reads the messages written in `[since, until)` from the transcripts of each format, and yields
 * them one session at a time, with the agent's last reply in the window. A subagent's
 * conversation is a session of its own, marked `child`.
 *
 * The text is handed to the caller in memory and kept nowhere: the walk reads in this process,
 * with no worker and no cache, and writes no file. What the caller does with the text is the
 * caller's to answer for. No loadsheet command calls this.
 *
 * loadsheet stores no cursor. A caller keeps its own mark: pass `until`, and give it as the next
 * walk's `since`. The window is on each message's own timestamp, so a line appended while the
 * walk runs is in exactly one of two back-to-back windows. A last line still being written is
 * skipped until it is whole. A harness stamps a message before it writes it, so a line that
 * reaches the disk after the walk read its file with a timestamp before `until` is in neither
 * window: a caller that cannot miss one sets `until` a few seconds in the past.
 *
 * A line with no timestamp is in no window. A file that cannot be read is passed over.
 *
 * @experimental The shape may change in any release while it is used by one program.
 */
export async function* readMessages(
  options: ReadMessagesOptions,
): AsyncGenerator<SessionMessages, void, undefined> {
  const since = Number(options.since);
  const until = options.until === undefined ? Date.now() : Number(options.until);
  if (Number.isNaN(since) || Number.isNaN(until)) {
    throw new TypeError("readMessages: since and until must be valid times");
  }
  const inWindow = (at: number) => at >= since && at < until;
  for (const format of options.formats) {
    const paths = new Set<string>();
    for (const root of format.roots(options.place)) {
      // A file last written before the window holds no message in it.
      for (const file of (await listTranscriptFiles(root, since)).files) paths.add(file.path);
    }
    for (const path of [...paths].sort()) {
      const read = await readTranscript(path, format, undefined, { place: options.place });
      if (!read) continue;
      const fromPath = format.fromPath?.(path);
      const sessions = new Map<
        string,
        { -readonly [K in keyof SessionMessages]: SessionMessages[K] }
      >();
      // An unterminated last line that parses is whole; one that does not gives no record.
      const lines: readonly MessageLine[] = [...read.records, ...read.tail];
      for (const line of lines) {
        const said: Message | Reply | undefined = line.message ?? line.reply;
        if (said === undefined || !inWindow(said.at)) continue;
        const child = line.child || fromPath?.child === true;
        const thread = line.thread ?? fromPath?.thread ?? UNKNOWN;
        const agent = child ? (line.agent ?? fromPath?.agent) : undefined;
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
        if (line.message !== undefined) {
          const { message } = line;
          // A child's file holds no prompt of the user's, even on a line that does not say whose it is.
          (session.messages as Message[]).push(
            child && message.by === "user"
              ? { by: "agent", kind: "brief", at: message.at, text: message.text }
              : message,
          );
        } else if (line.reply !== undefined) session.reply = line.reply;
      }
      yield* sessions.values();
    }
  }
}
