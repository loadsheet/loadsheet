// How Claude Code's JSONL transcript lines become messages, text included, for the walk in
// `@loadsheet/kit/messages` that hands them to the local program that called it. It classifies a
// user line with the usage reader's own `notPrompt` and `writtenBy`, so both agree on who wrote it.
// Nothing here makes a Fact, and nothing the scan, the CLI or the web imports reaches this file.
import { threadHash, viaT3, writtenBy } from "@loadsheet/kit";
import type { Message, MessageBy, MessageFormat, MessageLine } from "@loadsheet/kit/messages";
import { claudeRoots, NAME } from "./claude-code-machine.ts";
import { notPrompt, userText } from "./claude-code-transcripts.ts";
import { projectOfCwd } from "./path.ts";

/**
 * What one transcript remembers between lines: the session's entrypoint and folder, as the usage
 * reader takes them from the file's first dated line, and the `Agent` and `Task` calls no result
 * has answered yet, by their hashed ids. No text of a message.
 *
 * @experimental
 */
export interface ClaudeMessagesState {
  via?: string;
  folder?: string;
  calls?: string[];
}

type Json = Record<string, unknown>;
const isRecord = (value: unknown): value is Json =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Claude Code's placeholder model for messages that never reached the API. */
const SYNTHETIC_MODEL = "<synthetic>";
/** The line types the usage reader dates a session by. */
const READ = ["user", "assistant", "attachment", "system"];
/** The status of the tool result that says a background subagent started; its result comes later, as a notification. */
const LAUNCHED = "async_launched";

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

const COMMAND_NAME = /<command-name>\s*\/?([^<]*?)\s*<\/command-name>/u;
const COMMAND_ARGS = /<command-args>([\s\S]*?)<\/command-args>/u;
const SHELL_INPUT = /^<bash-input>([\s\S]*?)<\/bash-input>/u;

/**
 * What the user typed, for a line Claude Code wrapped in tags: `/name args` for a slash command,
 * `!cmd` for a shell line; undefined for any other wrapper, such as a command's output.
 */
const typed = (text: string): string | undefined => {
  const start = text.trimStart();
  if (start.startsWith("<command-name>") || start.startsWith("<command-message>")) {
    const name = COMMAND_NAME.exec(start)?.[1];
    if (!name) return undefined;
    const args = COMMAND_ARGS.exec(start)?.[1]?.trim();
    return args ? `/${name} ${args}` : `/${name}`;
  }
  const shell = SHELL_INPUT.exec(start)?.[1]?.trim();
  return shell ? `!${shell}` : undefined;
};

/** Who wrote a line, and the text that goes with it; a harness's line has none. */
type Authored = readonly [by: Exclude<MessageBy, { by: "harness" }>, text: string];
type Written = Authored | Extract<MessageBy, { by: "harness" }>;

/**
 * The result of a subagent, when the line's tool result names one that has finished and one of
 * its blocks answers an `Agent` or `Task` call this transcript made. Only that block is read: the
 * line's other tool results are other tools'. A line that answers no such call is not a result.
 */
const agentResult = (record: Json, state: ClaudeMessagesState): Authored | undefined => {
  const result = isRecord(record.toolUseResult) ? record.toolUseResult : undefined;
  if (typeof result?.agentId !== "string" || !result.agentId) return undefined;
  const content = isRecord(record.message) ? record.message.content : undefined;
  for (const block of Array.isArray(content) ? content : []) {
    if (!isRecord(block) || block.type !== "tool_result") continue;
    if (typeof block.tool_use_id !== "string") continue;
    const call = threadHash(block.tool_use_id);
    const at = state.calls?.indexOf(call) ?? -1;
    if (at === -1) continue;
    state.calls!.splice(at, 1);
    if (!state.calls!.length) delete state.calls;
    if (result.status === LAUNCHED) return undefined;
    return [
      { by: "agent", kind: "result", call, agent: threadHash(result.agentId) },
      textOf(block.content),
    ];
  }
  return undefined;
};

/**
 * Who wrote a user line. In order: the result of a subagent (`agentResult`); a notification in
 * the main conversation, as the usage reader counts a wake; a slash command or a shell line the
 * user typed; the reason `notPrompt` gives; an agent's brief, for a subagent's line, since a
 * subagent's file holds no prompt of the user's; else whoever `writtenBy` says. A line no rule
 * recognises is the user's.
 */
const author = (
  record: Json,
  state: ClaudeMessagesState,
  child: boolean,
  driven: boolean,
): Written => {
  const result = agentResult(record, state);
  if (result !== undefined) return result;
  const message = isRecord(record.message) ? record.message : undefined;
  const text = textOf(message?.content);
  const first = userText(record.message);
  const wrote = first === undefined ? undefined : writtenBy(first, { driven });
  if (!child && record.toolUseResult === undefined && wrote?.by === "wake") return [wrote, text];
  const reason = notPrompt(record);
  if (reason !== undefined) {
    // The expansion that follows a command is marked meta, and stays the harness's.
    const command = reason === "wrapper" && !child ? typed(first ?? "") : undefined;
    return command === undefined
      ? { by: "harness", reason }
      : [{ by: "user", kind: "command" }, command];
  }
  // A subagent's prompt came from the agent that started it, however it reads.
  if (child) return [{ by: "agent", kind: "brief" }, text];
  return [
    wrote?.by === "agent" ? { by: "agent", kind: "prompt" } : { by: "user", kind: "prompt" },
    text,
  ];
};

/**
 * Who wrote a message that was queued while the agent worked (an `attachment` line of type
 * `queued_command`, with the text in `prompt`). Claude Code queues a background task's
 * notification the same way, with `commandMode: "task-notification"`, and writes no user line
 * when either is delivered, so each is handed out once.
 */
const queued = (attachment: Json, child: boolean, driven: boolean): Written => {
  const text = textOf(attachment.prompt);
  const wrote = writtenBy(text, { driven });
  if (!child && wrote.by === "wake") return [wrote, text];
  if (attachment.commandMode === "task-notification") {
    return child ? { by: "harness", reason: "origin" } : [{ by: "wake", kind: "task" }, text];
  }
  if (attachment.origin !== undefined) return { by: "harness", reason: "origin" };
  // In a subagent's file it came from another agent.
  if (child || wrote.by === "agent") return [{ by: "agent", kind: "prompt" }, text];
  return [{ by: "user", kind: "queued" }, text];
};

/**
 * Claude Code's messages. Each user line is one message: a prompt the user wrote (an image alone
 * has no text), a slash command (`/name args`) or shell line (`!cmd`) they typed, an agent's, a
 * notification, or a line Claude Code wrote, with `notPrompt`'s reason and no text. A message
 * typed while the agent worked is stored as an attachment, and is the user's too, with
 * `kind: "queued"`.
 *
 * Only a line's own text is read: never a tool's input or output, but for a subagent's brief and
 * result. Those are read where the transcript holds them: in the subagent's own file its prompt is
 * `by: "agent"` with `kind: "brief"` and its last reply is the session's `lastReply`; in its
 * parent's, the `Agent` or `Task` call's prompt is a `brief` and the one tool result block that
 * answers that call is a `result`, each with the call's hashed id. The notice that a background
 * subagent started is not its result. An assistant line's text is a reply, of which the walk keeps
 * the last.
 *
 * An `id` hashes the line's `uuid`, with the block's index for a brief, since one assistant line
 * can start several subagents; a line with no `uuid` hashes its session, time and type instead.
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
  parse(line, state, { place, source }) {
    let record: unknown;
    try {
      record = JSON.parse(line);
    } catch {
      return [];
    }
    if (!isRecord(record) || typeof record.type !== "string" || !READ.includes(record.type)) {
      return [];
    }
    const stamp = typeof record.timestamp === "string" ? record.timestamp : "";
    const at = Date.parse(stamp);
    // A line with no time is in no window, and the session starts at its first dated line.
    if (Number.isNaN(at)) return [];
    if (state.via === undefined) {
      state.via =
        typeof record.entrypoint === "string" && NAME.test(record.entrypoint)
          ? record.entrypoint
          : "unknown";
      state.folder = projectOfCwd(record.cwd, place);
    }
    if (record.type === "system") return [];
    const session = typeof record.sessionId === "string" ? record.sessionId : "";
    const own = typeof record.agentId === "string" ? record.agentId : "";
    // A subagent's file is a child's, even on a line that does not say so.
    const child = record.isSidechain === true || source?.child === true;
    const thread = session ? threadHash(session) : source?.thread;
    const agent = child ? (own ? threadHash(own) : source?.agent) : undefined;
    const where = {
      via: state.via,
      project: state.folder ?? "unknown",
      child,
      ...(thread === undefined ? {} : { thread }),
      ...(agent === undefined ? {} : { agent }),
    };
    const key =
      typeof record.uuid === "string" && record.uuid
        ? record.uuid
        : `${session}|${own}|${stamp}|${record.type}`;
    const said = (written: Written, id = threadHash(key)): MessageLine => {
      const message: Message = Array.isArray(written)
        ? { ...written[0], id, at, text: written[1] }
        : { ...(written as Extract<MessageBy, { by: "harness" }>), id, at };
      return { ...where, message };
    };
    const driven = viaT3(state.via);
    if (record.type === "attachment") {
      const attachment = isRecord(record.attachment) ? record.attachment : undefined;
      if (attachment?.type !== "queued_command") return [];
      return [said(queued(attachment, child, driven))];
    }
    if (record.type === "user") return [said(author(record, state, child, driven))];
    const message = isRecord(record.message) ? record.message : undefined;
    if (message === undefined) return [];
    const lines: MessageLine[] = [];
    const text = textOf(message.content);
    if (text && message.model !== SYNTHETIC_MODEL && record.isApiErrorMessage !== true) {
      lines.push({ ...where, reply: { id: threadHash(key), at, text } });
    }
    const blocks = Array.isArray(message.content) ? message.content : [];
    for (const [index, block] of blocks.entries()) {
      if (!isRecord(block) || block.type !== "tool_use") continue;
      if (block.name !== "Agent" && block.name !== "Task") continue;
      const call = typeof block.id === "string" && block.id ? threadHash(block.id) : undefined;
      if (call !== undefined) state.calls = [...(state.calls ?? []), call];
      const prompt = isRecord(block.input) ? block.input.prompt : undefined;
      if (typeof prompt !== "string") continue;
      lines.push(
        said(
          [{ by: "agent", kind: "brief", ...(call === undefined ? {} : { call }) }, prompt],
          threadHash(`${key}#${index}`),
        ),
      );
    }
    return lines;
  },
};
