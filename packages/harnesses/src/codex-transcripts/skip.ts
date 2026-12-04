// Reading a line's head without parsing it, to skip the lines that count nothing.
import type { LineBytes } from "@loadsheet/kit";
import {
  BACKSLASH,
  BRACKET,
  CLOSE,
  COLON,
  COMMA,
  isSpace,
  OPEN,
  QUOTE,
} from "../transcript-usage.ts";
import type { CodexState } from "../codex-transcripts.ts";
import { isCall } from "./listing.ts";

/** The line types `parse` reads; it returns nothing for any other. */
const READ = new Set([
  "session_meta",
  "world_state",
  "turn_context",
  "event_msg",
  "response_item",
  "compacted",
]);
export const HEAD_BYTES = 256;
const skipSpace = (text: string, at: number) => {
  while (at < text.length && isSpace(text.charCodeAt(at))) at += 1;
  return at;
};
/** Where the string token at `at` closes, escapes and all; -1 when it is none or does not close. */
const stringEnd = (text: string, at: number) => {
  if (text.charCodeAt(at) !== QUOTE) return -1;
  for (let close = text.indexOf('"', at + 1); close !== -1; close = text.indexOf('"', close + 1)) {
    let escapes = 0;
    while (text.charCodeAt(close - 1 - escapes) === BACKSLASH) escapes += 1;
    if (escapes % 2 === 0) return close;
  }
  return -1;
};
/** The string token from `at` to `close`, when it holds no escapes. */
const plain = (text: string, at: number, close: number) => {
  const value = text.slice(at + 1, close);
  return value.includes("\\") ? undefined : value;
};

/**
 * Reads the object at `open` member by member, keeping the plain string values of the `wanted`
 * keys, until `enough` says so, a member it cannot read, or the first object or array member.
 * Returns that member's key and where its value starts.
 */
const leading = (
  text: string,
  open: number,
  wanted: ReadonlySet<string>,
  into: Map<string, string>,
  enough: (into: Map<string, string>) => boolean,
): { key: string; at: number } | undefined => {
  let at = open;
  for (;;) {
    at = skipSpace(text, at + 1);
    const keyEnd = stringEnd(text, at);
    const key = keyEnd === -1 ? undefined : plain(text, at, keyEnd);
    if (key === undefined) return undefined;
    at = skipSpace(text, keyEnd + 1);
    if (text.charCodeAt(at) !== COLON) return undefined;
    at = skipSpace(text, at + 1);
    const first = text.charCodeAt(at);
    if (first === OPEN || first === BRACKET) return { key, at };
    if (first === QUOTE) {
      const close = stringEnd(text, at);
      if (close === -1) return undefined;
      if (wanted.has(key)) {
        const value = plain(text, at, close);
        if (value !== undefined) into.set(key, value);
        if (enough(into)) return undefined;
      }
      at = close + 1;
    } else {
      while (at < text.length) {
        const code = text.charCodeAt(at);
        if (code === COMMA || code === CLOSE || isSpace(code)) break;
        at += 1;
      }
    }
    at = skipSpace(text, at);
    if (text.charCodeAt(at) !== COMMA) return undefined;
  }
};

interface Head {
  /** The line's `type`, when a plain string member before its first object. */
  type?: string;
  /** The payload's `type`, and its `role` or `name`, when plain string members before its first object. */
  payload: Map<string, string>;
}

const TOP = new Set(["type"]);
const PAYLOAD = new Set(["type", "role", "name"]);
const never = () => false;
/** Read until the payload's type, and a message's role or a call's name, are known. */
const known = (payload: Map<string, string>) => {
  const kind = payload.get("type");
  if (kind === "message") return payload.has("role");
  if (kind === "custom_tool_call" || kind === "function_call") return payload.has("name");
  return kind !== undefined;
};

/** What a line's first members say: Codex writes `type` before `payload`, and a payload's `type` first. */
export const readHead = (text: string): Head => {
  const top = new Map<string, string>();
  const payload = new Map<string, string>();
  const start = skipSpace(text, 0);
  if (text.charCodeAt(start) !== OPEN) return { payload };
  const next = leading(text, start, TOP, top, never);
  if (next?.key === "payload" && text.charCodeAt(next.at) === OPEN) {
    leading(text, next.at, PAYLOAD, payload, known);
  }
  return { type: top.get("type"), payload };
};

/** Whether the running task's prompt is still to come: the first user message that is not context. */
export const awaitsPrompt = (state: CodexState): boolean =>
  !state.copying && state.thread === "main" && state.task !== undefined && !state.task.prompted;

/** Context Codex sends as a user message of its own: the environment, instructions, a skill. */
const CONTEXT =
  /^(?:<(?:environment_context|user_instructions|user_shell_command|skill|turn_aborted|subagent_notification)\b|# AGENTS\.md|# Context from my IDE)/u;
/** Where the user's request starts in a message that opens with the IDE's state, as Codex marks it. */
const REQUEST = "## My request for Codex:";

/** Blocks of context Codex adds about the world outside, such as `<external_browser_info>`; an id after `external_` is any text up to `>`, repeated in the closing tag. */
const EXTERNAL = /^(?:\s*<(external_[^>]*)>[\s\S]*?<\/\1>)+/u;

/** The request the user wrote in a user message, or undefined for context Codex sent. */
export const requestOf = (text: string): string | undefined => {
  const own = text.replace(EXTERNAL, "").trimStart();
  const at = own.indexOf(REQUEST);
  const request = at === -1 ? own : own.slice(at + REQUEST.length);
  if (at === -1 && CONTEXT.test(own)) return undefined;
  return request.trim() ? request.trim() : undefined;
};

/** A message does something only through these fragments, each until its part of State is set. */
const quietMessage = (line: LineBytes, state: CodexState, role: string | undefined) => {
  const developer =
    (state.skills || !line.includes("<skills_instructions>")) &&
    (state.mcp || !line.includes("<tools>"));
  if (role === "developer") return developer;
  const user =
    (state.instructions || !line.includes("# AGENTS.md instructions")) &&
    (state.copying || !line.includes("<skill>")) &&
    !awaitsPrompt(state);
  if (role === "user") return user;
  return role !== undefined || (developer && user);
};

/**
 * True only when `parse` would return no Facts and leave `state` as it is. Reads the line's first
 * members, and searches the whole line only for strings whose absence settles it. It assumes, as
 * Codex's writer (serde_json) guarantees, no duplicate keys and no escaped printable ASCII; a line
 * that is not JSON is a no-op either way.
 */
export const skip = (line: LineBytes, state: CodexState): boolean => {
  const head = readHead(line.slice(0, HEAD_BYTES));
  const { type } = head;
  if (type === undefined) return false;
  if (!READ.has(type)) return true;
  if (type === "session_meta") return state.started;
  if (state.day === undefined || state.via === undefined) return true;
  // A copied compaction is the parent's; a `turn_context` may name a new model.
  if (type === "compacted") return state.copying;
  if (type === "turn_context") return false;
  if (type === "world_state") {
    return (
      (state.skills || !line.includes('"host_skills"')) &&
      (state.instructions || !line.includes('"agents_md"')) &&
      (state.mcp || !line.includes('"tools"'))
    );
  }
  const kind = head.payload.get("type");
  const is = (name: string) => (kind === undefined ? line.includes(`"${name}"`) : kind === name);
  if (type === "event_msg") {
    // Every `token_count` moves the running totals, a copied one too, and every `task_started`
    // either ends a copy or starts a turn.
    if (is("token_count") || is("task_started")) return false;
    if (state.mcpCalls && (is("mcp_tool_call_end") || is("task_complete") || is("turn_aborted")))
      return false;
    if (state.mcpCalls && is("item_completed") && line.includes('"McpToolCall"')) return false;
    return (
      state.copying || state.task === undefined || (!is("task_complete") && !is("turn_aborted"))
    );
  }
  const message = kind === undefined || kind === "message";
  // Every tool call of the session's own counts.
  if (!state.copying && (kind === undefined || isCall(kind))) return false;
  return !message || quietMessage(line, state, head.payload.get("role"));
};
