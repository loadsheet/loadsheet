// Reading a line of tools' results from its bytes. Such a line is most of what a transcript holds,
// and while calls wait for their results `skip` cannot drop it, yet all `parse` does with it is
// retire the calls it answers. The whole line is checked as JSON, so a line `parse` would find
// broken is never read here.
import type { Fact, LineBytes } from "@loadsheet/kit";
import type { ClaudeState } from "../claude-code-transcripts.ts";
import { BACKSLASH, BRACKET, CLOSE, COLON, COMMA, OPEN, QUOTE } from "../transcript-usage.ts";
import { skipSpace, valueEnd } from "../t3-scan-cache-bytes.ts";
import { answered } from "./agents.ts";
import { bytesHash } from "./records.ts";
import { isEmpty, isToken } from "./skip.ts";

const CLOSE_BRACKET = 0x5d;

const unproven = (): never => {
  throw new Error("unproven");
};

/**
 * Where the string at `at` closes when it holds no escape and only printable ASCII, so its bytes
 * are the UTF-16 code units `parse` would read; -1 when it does not.
 */
const asciiEnd = (bytes: Uint8Array, at: number) => {
  if (bytes[at] !== QUOTE) return -1;
  for (let close = at + 1; close < bytes.length; close += 1) {
    const code = bytes[close]!;
    if (code === QUOTE) return close;
    if (code === BACKSLASH || code < 0x20 || code > 0x7e) return -1;
  }
  return -1;
};

/**
 * Walks the object at `at`, calling `member` with each key's quotes and where its value starts;
 * `member` returns where the value ends. A key with an escape may spell any name, so it is not
 * read. Returns where the object ends.
 */
const members = (
  bytes: Uint8Array,
  at: number,
  member: (key: number, keyEnd: number, value: number) => number,
): number => {
  if (bytes[at] !== OPEN) unproven();
  at = skipSpace(bytes, at + 1);
  if (bytes[at] === CLOSE) return at + 1;
  for (;;) {
    const key = at;
    const keyEnd = asciiEnd(bytes, key);
    if (keyEnd === -1) unproven();
    at = skipSpace(bytes, keyEnd + 1);
    if (bytes[at] !== COLON) unproven();
    at = skipSpace(bytes, member(key, keyEnd, skipSpace(bytes, at + 1)));
    if (bytes[at] === CLOSE) return at + 1;
    if (bytes[at] !== COMMA) unproven();
    at = skipSpace(bytes, at + 1);
  }
};

/** Whether the value `valueEnd` read at `at` is `true`: no other value starts with `t`. */
const isTrue = (bytes: Uint8Array, at: number) => bytes[at] === 0x74;

/** One result: where its call's id sits, quotes left out, and whether it says the call failed. */
type Result = [start: number, end: number, error: boolean];

/**
 * The results a message's `content` holds, when every block of it is a `tool_result`, which
 * makes the line no prompt and gives it no text. Returns where the array ends.
 */
const readContent = (bytes: Uint8Array, at: number, results: Result[]) => {
  if (bytes[at] !== BRACKET) unproven();
  at = skipSpace(bytes, at + 1);
  if (bytes[at] === CLOSE_BRACKET) return at + 1;
  for (;;) {
    // JSON.parse keeps a key's last value; so does each assignment here.
    let result = false;
    let id: readonly [number, number] | undefined;
    let error = false;
    at = skipSpace(
      bytes,
      members(bytes, at, (key, keyEnd, value) => {
        const end = valueEnd(bytes, value);
        if (isToken(bytes, key, keyEnd, "type")) {
          result = bytes[value] === QUOTE && isToken(bytes, value, end - 1, "tool_result");
          if (!result) unproven();
        } else if (isToken(bytes, key, keyEnd, "tool_use_id")) {
          if (bytes[value] !== QUOTE) id = undefined;
          else if (asciiEnd(bytes, value) === end - 1) id = [value + 1, end - 1];
          else unproven();
        } else if (isToken(bytes, key, keyEnd, "is_error")) error = isTrue(bytes, value);
        return end;
      }),
    );
    if (!result) unproven();
    if (id !== undefined) results.push([id[0], id[1], error]);
    if (bytes[at] === CLOSE_BRACKET) return at + 1;
    if (bytes[at] !== COMMA) unproven();
    at = skipSpace(bytes, at + 1);
  }
};

/**
 * `parse`'s Facts for a `user` line that holds only tools' results, with `state` changed as
 * `parse` changes it; undefined, with `state` as it was, for any line where `parse` may do more,
 * such as a prompt, a stop, an Agent call's result, the session's first line or a pending
 * listing, and for any line it cannot read for sure.
 */
export const results = (line: LineBytes, state: ClaudeState): Fact[] | undefined => {
  if (
    state.day === undefined ||
    state.command !== undefined ||
    !isEmpty(state.mcp) ||
    !isEmpty(state.project)
  )
    return undefined;
  const { bytes } = line;
  const found: Result[] = [];
  let user = false;
  let message = false;
  let content = false;
  let side = false;
  let agentId = false;
  try {
    const at = skipSpace(bytes, 0);
    const end = skipSpace(
      bytes,
      members(bytes, at, (key, keyEnd, value) => {
        // Claude Code writes a user line's type before its message, and other lines' after their
        // message or attachment: this stops before reading those.
        if (!user && (bytes[value] === OPEN || bytes[value] === BRACKET)) unproven();
        if (isToken(bytes, key, keyEnd, "message")) {
          if (message) unproven();
          message = true;
          return members(bytes, value, (inner, innerEnd, blocks) => {
            if (!isToken(bytes, inner, innerEnd, "content")) return valueEnd(bytes, blocks);
            if (content) unproven();
            content = true;
            return readContent(bytes, blocks, found);
          });
        }
        if (isToken(bytes, key, keyEnd, "toolUseResult") && bytes[value] === OPEN) {
          return members(bytes, value, (inner, innerEnd, result) => {
            if (isToken(bytes, inner, innerEnd, "agentId")) agentId = true;
            else if (isToken(bytes, inner, innerEnd, "interrupted") && isTrue(bytes, result))
              unproven();
            return valueEnd(bytes, result);
          });
        }
        const end = valueEnd(bytes, value);
        if (isToken(bytes, key, keyEnd, "type")) {
          if (bytes[value] !== QUOTE || !isToken(bytes, value, end - 1, "user")) unproven();
          user = true;
        } else if (isToken(bytes, key, keyEnd, "isSidechain")) side = isTrue(bytes, value);
        else if (isToken(bytes, key, keyEnd, "origin")) unproven();
        return end;
      }),
    );
    if (end !== bytes.length || found.length === 0) return undefined;
  } catch {
    return undefined;
  }
  // The main chain's first line starts the session; an Agent call's result names a subagent.
  if (side ? state.agents !== undefined : !state.started || agentId) return undefined;
  const facts: Fact[] = [];
  for (const [start, end, error] of found)
    answered(state, bytesHash(bytes, start, end), error, facts);
  return facts;
};
