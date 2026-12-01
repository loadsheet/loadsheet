// How Claude Code's JSONL transcript lines become messages, text included, for the walk in
// `@loadsheet/kit/node` that hands them to the local program that called it. It classifies a user
// line with the usage reader's own `notPrompt` and `writtenBy`, so both agree on who wrote it.
// Nothing here makes a Fact, and nothing the scan, the CLI or the web imports reaches this file.
import {
  threadHash,
  viaT3,
  writtenBy,
  type MessageBy,
  type MessageFormat,
  type MessageLine,
} from "@loadsheet/kit";
import { claudeRoots, NAME } from "./claude-code-machine.ts";
import { notPrompt, userText } from "./claude-code-transcripts.ts";
import { projectOfCwd } from "./path.ts";

/**
 * What one transcript remembers between lines: the session's entrypoint and folder, as the usage
 * reader takes them from the file's first dated line. No text of a message.
 *
 * @experimental
 */
export interface ClaudeMessagesState {
  via?: string;
  folder?: string;
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Claude Code's placeholder model for messages that never reached the API. */
const SYNTHETIC_MODEL = "<synthetic>";
/** The line types the usage reader dates a session by. */
const READ = ["user", "assistant", "attachment", "system"];

/** The text of every text block in `content`, or `content` itself when it is a string. */
const textOf = (content: unknown): string => {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .flatMap((block) =>
      isRecord(block) && block.type === "text" && typeof block.text === "string"
        ? [block.text]
        : [],
    )
    .join("\n");
};

/** The text a subagent returned: what the tool result blocks of its parent's line hold. */
const resultText = (content: unknown): string =>
  Array.isArray(content)
    ? content
        .flatMap((block) =>
          isRecord(block) && block.type === "tool_result" ? [textOf(block.content)] : [],
        )
        .filter(Boolean)
        .join("\n")
    : "";

/**
 * Who wrote a user line. In order: the result of a subagent its tool result names; a notification
 * in the main conversation, as the usage reader counts a wake; the reason `notPrompt` gives; an
 * agent's brief, for a subagent's line; else whoever `writtenBy` says. A line no rule recognises is
 * the user's.
 */
const author = (record: Json, child: boolean, driven: boolean): MessageBy => {
  const result = isRecord(record.toolUseResult) ? record.toolUseResult : undefined;
  if (typeof result?.agentId === "string" && result.agentId) return { by: "agent", kind: "result" };
  const text = userText(record.message);
  const wrote = text === undefined ? undefined : writtenBy(text, { driven });
  if (!child && result === undefined && wrote?.by === "wake") return wrote;
  const reason = notPrompt(record);
  if (reason !== undefined) return { by: "harness", reason };
  // A subagent's prompt came from the agent that started it, however it reads.
  if (child) return { by: "agent", kind: "brief" };
  return wrote === undefined || wrote.by === "wake" ? { by: "user" } : wrote;
};

/**
 * Claude Code's messages. Each user line is one message: a prompt the user wrote (an image alone
 * has no text), an agent's, a notification, or a line Claude Code wrote, with `notPrompt`'s
 * reason. Only a line's own text is read: never a tool's input or output, but for a subagent's
 * brief and result. Those are read where the transcript holds them: in the subagent's own file its
 * prompt is `by: "agent"` with `kind: "brief"` and its last reply is the session's `reply`; in its
 * parent's, the `Agent` or `Task` call's prompt is a `brief` and the tool result that names the
 * subagent is a `result`. An assistant line's text is a reply, of which the walk keeps the last.
 *
 * @experimental
 */
export const claudeMessages: MessageFormat<ClaudeMessagesState> = {
  harness: "claude-code",
  roots: claudeRoots,
  fromPath(path) {
    const at = path.replaceAll("\\", "/");
    const sub = /(?:^|\/)([^/]+)\/subagents\/(?:.*\/)?agent-([^/]+?)\.jsonl(?:\.zst)?$/u.exec(at);
    if (sub) return { child: true, thread: threadHash(sub[1]!), agent: threadHash(sub[2]!) };
    const main = /(?:^|\/)([^/]+?)\.jsonl(?:\.zst)?$/u.exec(at);
    return { child: false, ...(main ? { thread: threadHash(main[1]!) } : {}) };
  },
  // The usage reader's own gate, so both read the same lines.
  markers: ['"entrypoint"'],
  initial: () => ({}),
  parse(line, state, place) {
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return [];
    }
    if (!isRecord(record) || typeof record.type !== "string" || !READ.includes(record.type)) {
      return [];
    }
    const at = typeof record.timestamp === "string" ? Date.parse(record.timestamp) : NaN;
    // A line with no time is in no window, and the session starts at its first dated line.
    if (Number.isNaN(at)) return [];
    if (state.via === undefined) {
      state.via =
        typeof record.entrypoint === "string" && NAME.test(record.entrypoint)
          ? record.entrypoint
          : "unknown";
      state.folder = projectOfCwd(record.cwd, place);
    }
    if (record.type !== "user" && record.type !== "assistant") return [];
    const child = record.isSidechain === true;
    const where = {
      via: state.via,
      project: state.folder ?? "unknown",
      child,
      ...(typeof record.sessionId === "string" && record.sessionId
        ? { thread: threadHash(record.sessionId) }
        : {}),
      ...(child && typeof record.agentId === "string" && record.agentId
        ? { agent: threadHash(record.agentId) }
        : {}),
    };
    const message = isRecord(record.message) ? record.message : undefined;
    if (record.type === "user") {
      const by = author(record, child, viaT3(state.via));
      const text =
        by.by === "agent" && by.kind === "result"
          ? resultText(message?.content)
          : textOf(message?.content);
      return [{ ...where, message: { ...by, at, text } }];
    }
    if (message === undefined) return [];
    const lines: MessageLine[] = [];
    const text = textOf(message.content);
    if (text && message.model !== SYNTHETIC_MODEL && record.isApiErrorMessage !== true) {
      lines.push({ ...where, reply: { at, text } });
    }
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (!isRecord(block) || block.type !== "tool_use") continue;
      if (block.name !== "Agent" && block.name !== "Task") continue;
      const prompt = isRecord(block.input) ? block.input.prompt : undefined;
      if (typeof prompt !== "string") continue;
      lines.push({ ...where, message: { by: "agent", kind: "brief", at, text: prompt } });
    }
    return lines;
  },
};
