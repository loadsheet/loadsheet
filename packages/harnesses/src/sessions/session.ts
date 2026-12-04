// The shape a session reader returns, and what the readers share. A reader hands a session's
// steps, tool input and output included, to the program that called it, and to nothing else.
import type { Thread } from "@loadsheet/schema";
import { jsonRecord } from "../json.ts";

/** The harnesses whose transcripts `@loadsheet/harnesses/sessions` reads. */
export type SessionHarness = "claude-code" | "codex";

/**
 * Tokens, split the way usage counts them. `input` holds neither cache reads nor cache writes, so
 * the input sent is `input + cacheRead + cacheWrite`. `reasoning` is part of `output`.
 */
export interface SessionUsage {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  reasoning: number;
}

/**
 * The tokens of one model in one conversation of the file: its main one, or one subagent's. A
 * request whose model the transcript does not name counts under `unknown`.
 */
export interface SessionModelUsage extends SessionUsage {
  model: string;
  thread: Thread;
  /** The subagent's id, when the transcript names it. */
  agent?: string;
}

/** Where a step was written: the time its line says, and the conversation it belongs to. */
interface StepPlace {
  /** Epoch milliseconds; absent when the line says no time. */
  at?: number;
  /** `subagent` for a subagent's line, in its own file or in its parent's. */
  thread: Thread;
  /** The subagent's id, when the transcript names it. */
  agent?: string;
}

/**
 * Text in the conversation. `user` is a prompt a person or an agent wrote, not text the harness
 * added (context, a command's output, a tool result). `assistant` is the model's reply, and
 * `reasoning` its thinking, when the transcript holds its text.
 */
export interface SessionText extends StepPlace {
  type: "user" | "assistant" | "reasoning";
  /** The harness's id for the message, when it gives one. */
  id?: string;
  text: string;
  /** How the harness labelled a reply, when it does: Codex marks a final answer. */
  phase?: "commentary" | "final";
}

/** A tool call, and its result once the transcript holds one. */
export interface SessionToolCall extends StepPlace {
  type: "tool";
  /** The call's id, which its result names. */
  id?: string;
  /** The tool as the model called it; an MCP tool as `mcp__<server>__<tool>`. */
  name: string;
  /**
   * What the model passed, as the transcript records it: Codex's `function_call` arguments stay
   * the JSON text it wrote, and the caller decodes them.
   */
  input: unknown;
  /** The result as the harness wrote it for the model; absent until the call has one. */
  output?: unknown;
  /** A structured result the harness keeps beside `output`, such as Claude Code's `toolUseResult`. */
  details?: unknown;
  /** The harness marked the result as an error. */
  failed?: true;
  /** When the result was written, in epoch milliseconds. */
  endedAt?: number;
}

export type SessionStep = SessionText | SessionToolCall;

/**
 * Why the session's last turn did not finish: `aborted` when it was stopped, `error` when the
 * harness or the API reported an error, `refused` when the model refused.
 */
export interface SessionError {
  kind: "aborted" | "error" | "refused";
  /** What the harness said: the reason for an abort, an error's message. */
  message?: string;
}

/**
 * One transcript file, read. Its steps are in the order the file holds them, a subagent's lines
 * among them. Identifiable copies of a fork's parent history are excluded from steps and `usage`.
 * A single file may not have enough provenance to identify its copied history.
 *
 * @experimental
 */
export interface Session {
  harness: SessionHarness;
  /** The harness's own session id. */
  id?: string;
  /** `subagent` when the whole file is a subagent's conversation. */
  thread: Thread;
  /** The session this one was forked or spawned from, by its id. */
  parent?: string;
  cwd?: string;
  /** The version of the harness that wrote the file. */
  version?: string;
  /** Epoch milliseconds of the first and last dated lines. */
  startedAt?: number;
  endedAt?: number;
  /** Every model that answered or was set for a turn, in the order first named. */
  models: string[];
  /** The reasoning effort the first turn that names one ran at. */
  effort?: string;
  /**
   * The answer the harness recorded when the last turn completed, such as Codex's
   * `task_complete.last_agent_message`, which may match no assistant step.
   */
  answer?: string;
  error?: SessionError;
  steps: SessionStep[];
  usage: SessionModelUsage[];
  /** Lines that held no JSON object, such as a last line cut off mid-write. */
  unreadLines: number;
}

const USAGE_KEYS = ["input", "cacheRead", "cacheWrite", "output", "reasoning"] as const;

const noUsage = (): SessionUsage => ({
  input: 0,
  cacheRead: 0,
  cacheWrite: 0,
  output: 0,
  reasoning: 0,
});

/** The sum of `usage`, such as a session's entries for its main conversation. */
export const sumUsage = (usage: readonly SessionUsage[]): SessionUsage => {
  const sum = noUsage();
  for (const tokens of usage) for (const key of USAGE_KEYS) sum[key] += tokens[key];
  return sum;
};

/** Adds `tokens` to the entry of `usage` for the same model, thread and agent, made if missing. */
export const addUsage = (
  usage: SessionModelUsage[],
  { model, thread, agent }: Pick<SessionModelUsage, "model" | "thread" | "agent">,
  tokens: SessionUsage,
): void => {
  let entry = usage.find(
    (each) => each.model === model && each.thread === thread && each.agent === agent,
  );
  if (entry === undefined) {
    entry = { model, thread, ...(agent === undefined ? {} : { agent }), ...noUsage() };
    usage.push(entry);
  }
  for (const key of USAGE_KEYS) entry[key] += tokens[key];
};

/**
 * A JSONL transcript's objects, and the count of lines that held none: a line cut off mid-write,
 * or one that is not a JSON object. Blank lines are neither.
 */
export const jsonLines = (text: string): { records: Record<string, unknown>[]; unread: number } => {
  const records: Record<string, unknown>[] = [];
  let unread = 0;
  for (const line of text.split("\n")) {
    if (!line.trim()) continue;
    const record = jsonRecord(line);
    if (record === undefined) unread += 1;
    else records.push(record);
  }
  return { records, unread };
};
