// What a message reader is written against. A message's text is handed, in memory, to the local
// program that called `readMessages` in `@loadsheet/kit/node`, and to nothing else: no Fact, State,
// Tally, Scan, Report or cache has a field for it.
import type { Place } from "./index.ts";
import type { WakeKind } from "./tone.ts";

/**
 * Who wrote a message: the user; an agent in the user's place (`kind` says when it is the brief a
 * subagent received or the result it returned); a notification a harness wrote, with its kind; or
 * the harness itself, with the reason its reader gives for the line not being a prompt.
 *
 * @experimental
 */
export type MessageBy =
  | { readonly by: "user" }
  | { readonly by: "agent"; readonly kind?: "brief" | "result" }
  | { readonly by: "wake"; readonly kind: WakeKind }
  | { readonly by: "harness"; readonly reason: string };

/**
 * One message of a session: when its line says it was written, in epoch milliseconds, who wrote
 * it, and its text. The text is the line's own text blocks; a tool's input and output are not read.
 *
 * @experimental
 */
export type Message = MessageBy & { readonly at: number; readonly text: string };

/**
 * The agent's reply: the text of one assistant message and when it was written, in epoch ms.
 *
 * @experimental
 */
export interface Reply {
  readonly at: number;
  readonly text: string;
}

/**
 * What a message reader says of one transcript line: the conversation the line belongs to, and
 * either a message or a reply of the agent's.
 *
 * @experimental
 */
export interface MessageLine {
  /** The entrypoint that started the session, such as `cli`. */
  readonly via: string;
  /** The folder the session ran in, as the Files keys paths (`~/...` under the home), or `unknown`. */
  readonly project: string;
  /** Whether harness metadata on the line says a subagent's conversation holds it. */
  readonly child: boolean;
  /** The thread, as `threadHash` gives it; a child's is its parent's. */
  readonly thread?: string;
  /** A child's own conversation, as `threadHash` gives it. */
  readonly agent?: string;
  readonly message?: Message;
  readonly reply?: Reply;
}

/**
 * How a harness's transcript lines become messages. It has the shape of the `LineFormat` that
 * `readTranscript` in `@loadsheet/kit/node` reads, with a state of its own that holds no text, and
 * no cache ever stores that state: each file is read from its start.
 *
 * @experimental
 */
export interface MessageFormat<State = unknown> {
  /** The harness's id, such as `claude-code`. */
  readonly harness: string;
  /** The directories its session transcripts are under, absolute. */
  roots(place: Place): string[];
  /**
   * What a transcript's path says of its session, for a line that does not say it: whether the
   * file is a child's, and the thread and child ids, hashed with `threadHash`.
   */
  fromPath?(path: string): {
    readonly child: boolean;
    readonly thread?: string;
    readonly agent?: string;
  };
  /** A line that contains none of these byte strings is skipped before it is decoded. */
  readonly markers: readonly [string, ...string[]];
  /** Plain JSON data, with no text of a message in it. */
  initial(): State;
  /** May mutate `state`. A throw fails the whole file, so catch malformed lines inside. */
  parse(line: string, state: State, place?: Place): readonly MessageLine[];
}

/**
 * One session's messages inside the window a walk was given.
 *
 * @experimental
 */
export interface SessionMessages {
  /** The harness's id, such as `claude-code`. */
  readonly harness: string;
  /** The entrypoint that started the session, such as `cli`. */
  readonly via: string;
  /** The folder the session ran in, as usage keys a project before it resolves it to a repository. */
  readonly project: string;
  /** Whether it is a subagent's conversation, from harness metadata and never from how a message reads. */
  readonly child: boolean;
  /** The thread, as `threadHash` gives it: the same id usage keys the thread by. A child's is its parent's. */
  readonly thread: string;
  /** A child's own conversation, as `threadHash` gives it, when the transcript names it. */
  readonly agent?: string;
  /** In the order the transcript holds them. */
  readonly messages: readonly Message[];
  /** The agent's last reply in the window; for a child, the result it returned. */
  readonly reply?: Reply;
}
