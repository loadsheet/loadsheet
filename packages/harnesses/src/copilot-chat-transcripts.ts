// VS Code's chat sessions, as its local agent harness (Copilot Chat) saves them:
// `chatSessions/<id>.jsonl`, an operation log. Its first line, `{kind: 0, v}`, is the whole
// session; each later line changes it: `{kind: 1, k, v}` sets the value at path `k`,
// `{kind: 2, k, v, i}` cuts the array at `k` to `i` items and appends `v`, `{kind: 3, k}` deletes.
// Past 1024 lines VS Code rewrites the file as one `kind: 0` line, and kit reads a rewritten file
// from its start.
//
// Source: microsoft/vscode, `chat/common/model/objectMutationLog.ts` (the log) and
// `chatSessionOperationLog.ts` (what a session and a request hold), `chatModel.ts` (how a
// response's tokens add up) and `chatService.ts` (`ResponseModelState`, a tool call's part); the
// Copilot extension's `prompt/common/conversation.ts` and `intents.ts` (`toolCallRounds`, one per
// model call, and `resolvedModel` in a result's metadata).
//
// A request is a prompt and its response. Its `completionTokens` is the response's output, summed
// over its model calls; `promptTokens` is only the last call's prompt, so no request's input is
// known, unless the provider sent whole-turn `modelTotals`, which give each model's input, cached
// and output tokens. A subagent's model calls report none. Requests are addressed by index, and a
// change in the middle of the list writes every request after it again, so each request is
// counted once by its id, hashed, and only what grew since is added.
import {
  activeGap,
  threadHash,
  toolName,
  type Fact,
  type Place,
  type TranscriptFormat,
  type UsageTokensFact,
} from "@loadsheet/kit";
import type { Day, Thread } from "@loadsheet/schema";
import { mcpToolName } from "./claude-code-machine.ts";
import { isRecord, jsonRecord } from "./json.ts";
import { count, instantOf, projectOfCwd, tokensOf } from "./store-facts.ts";

/** What the reader keeps of one request: numbers and hashes. */
export interface ChatRequest {
  day: Day;
  hour: number;
  ms: number;
  model: string;
  /** Started by VS Code rather than typed: not a turn. */
  system: boolean;
  /** Seconds of work before it, given with its first tokens. */
  active: number;
  /** Fallback output from `completionTokens`, superseded by per-model totals. */
  out: number;
  usageProject?: string;
  /** Input, cached and output counted per model from `modelTotals`. */
  totals: Record<string, [number, number, number]>;
  /** Model calls counted. */
  calls: number;
  /** Whether its end was counted. */
  ended: boolean;
  /** Its tool calls' and subagents' ids, hashed short. */
  tools: string[];
  subagents: string[];
}

/** What the reader remembers within one session file. */
export interface CopilotChatState {
  /** False once the file's first line is not a chat session's. */
  valid?: boolean;
  day?: Day;
  project?: string;
  threadId?: string;
  /** The requests' hashed ids, by index. */
  ids: string[];
  requests: Record<string, ChatRequest>;
  /** The last request's start, in epoch milliseconds. */
  at?: number;
}

const VIA = "vscode";
const MODEL = /^[\w.:/@-]{1,128}$/u;
const COMPLETE = 1;
const CANCELLED = 2;
const FAILED = 3;

const short = (id: string) => threadHash(id).slice(0, 8);

/** A model id as a request names it, without the `copilot/` vendor prefix. */
const modelOf = (value: unknown) =>
  typeof value === "string" && MODEL.test(value) ? value.replace(/^copilot\//u, "") : undefined;

/** A `file://` working directory as a project. */
const projectOfUri = (value: unknown, place?: Place) => {
  if (typeof value !== "string" || !value.startsWith("file://")) return "unknown";
  try {
    const url = new URL(value);
    if (url.hostname) return "unknown";
    const path = decodeURIComponent(url.pathname);
    return projectOfCwd(
      /^[A-Za-z]:[\\/]/u.test(place?.home ?? "") ? path.replace(/^\/(?=[A-Za-z]:\/)/u, "") : path,
      place,
    );
  } catch {
    // A URI that is not a URL, or a path with a broken `%` escape, names no folder.
    return "unknown";
  }
};

/** A tool call's name: `mcp:<server>` for an MCP tool, else its tool id. */
const callTool = (part: Record<string, unknown>) => {
  const source = isRecord(part.source) ? part.source : {};
  if (source.type === "mcp") {
    return toolName(
      typeof source.label === "string" && source.label
        ? `mcp:${mcpToolName(source.label)}`
        : undefined,
    );
  }
  if (source.type === "user") return "other";
  return toolName(typeof part.toolId === "string" ? part.toolId : undefined);
};

/** Reads one session's log: the session, then each request as its fields arrive. */
const reader = (state: CopilotChatState) => {
  const project = () => state.project ?? "unknown";
  const tokens = (
    request: ChatRequest,
    model: string,
    counts: { input: number; cacheRead: number; output: number },
    requests: number,
  ): UsageTokensFact => {
    const active = request.active;
    request.active = 0;
    return {
      type: "usage-tokens",
      day: request.day,
      via: VIA,
      project: request.usageProject ?? project(),
      thread: "main",
      model,
      requests,
      ...tokensOf({ ...counts, cacheWrite: 0, reasoning: 0 }),
      ...(active > 0 ? { activeSeconds: active } : {}),
      ...(state.threadId ? { threadId: state.threadId } : {}),
    };
  };

  /** Model calls up to `calls`, each in the hour it started when `starts` gives it. */
  const callsUpTo = (request: ChatRequest, calls: number, starts: unknown[] = []): Fact[] => {
    if (calls <= request.calls) return [];
    request.usageProject ??= project();
    const facts: Fact[] = [
      tokens(request, request.model, { input: 0, cacheRead: 0, output: 0 }, calls - request.calls),
    ];
    for (let call = request.calls; call < calls; call += 1) {
      const at = instantOf(starts[call]) ?? request;
      facts.push({ type: "usage-hour", day: at.day, hour: at.hour, thread: "main", requests: 1 });
    }
    request.calls = calls;
    return facts;
  };

  const field = (request: ChatRequest, name: string, value: unknown): Fact[] => {
    if (name === "modelId") {
      request.model = modelOf(value) ?? request.model;
      return [];
    }
    if (name === "result") {
      const metadata = isRecord(value) && isRecord(value.metadata) ? value.metadata : {};
      request.model = modelOf(metadata.resolvedModel) ?? request.model;
      const rounds = Array.isArray(metadata.toolCallRounds) ? metadata.toolCallRounds : undefined;
      if (rounds === undefined) return [];
      return callsUpTo(
        request,
        rounds.length,
        rounds.map((round) => (isRecord(round) ? round.timestamp : undefined)),
      );
    }
    if (name === "completionTokens") {
      const output = count(value);
      if (Object.keys(request.totals).length > 0 || output <= request.out) return [];
      request.out = output;
      request.usageProject ??= project();
      return [];
    }
    if (name === "modelTotals") {
      if (!Array.isArray(value)) return [];
      const facts: Fact[] = [];
      for (const entry of value) {
        if (!isRecord(entry)) continue;
        const model = modelOf(entry.model) ?? "unknown";
        if (Object.hasOwn(Object.prototype, model)) continue;
        request.usageProject ??= project();
        const [input, cached, output] = request.totals[model] ?? [0, 0, 0];
        const next: [number, number, number] = [
          Math.max(input, count(entry.inputTokens)),
          Math.max(cached, count(entry.cachedTokens)),
          Math.max(output, count(entry.outputTokens)),
        ];
        request.totals[model] = next;
        const grown = {
          input: next[0] - input,
          cacheRead: next[1] - cached,
          output: next[2] - output,
        };
        if (grown.input + grown.cacheRead + grown.output > 0)
          facts.push(tokens({ ...request, active: 0 }, model, grown, 0));
      }
      if (Object.keys(request.totals).length === 0) return [];
      request.out = 0;
      return facts;
    }
    if (name === "modelState") {
      const settled = isRecord(value) ? value.value : undefined;
      if (request.ended || (settled !== COMPLETE && settled !== CANCELLED && settled !== FAILED)) {
        return [];
      }
      request.ended = true;
      if (request.system) return [];
      const end = instantOf(isRecord(value) ? value.completedAt : undefined);
      return [
        {
          type: "usage-turn",
          day: request.day,
          via: VIA,
          project: project(),
          thread: "main",
          ...(settled === CANCELLED ? { interrupted: 1 } : {}),
          ...(end === undefined ? {} : { timed: 1, durationMs: Math.max(0, end.ms - request.ms) }),
        },
      ];
    }
    if (name === "isSystemInitiated") {
      request.system ||= value === true;
      return [];
    }
    return [];
  };

  const parts = (request: ChatRequest, value: unknown): Fact[] => {
    if (!Array.isArray(value)) return [];
    const facts: Fact[] = [];
    for (const part of value) {
      if (!isRecord(part) || part.kind !== "toolInvocationSerialized") continue;
      if (typeof part.toolCallId !== "string" || !part.toolCallId) continue;
      const id = short(part.toolCallId);
      if (request.tools.includes(id)) continue;
      request.tools.push(id);
      const subagent =
        typeof part.subAgentInvocationId === "string" ? part.subAgentInvocationId : "";
      const thread: Thread = subagent ? "subagent" : "main";
      const at = instantOf(part.startedAt) ?? request;
      facts.push({ type: "usage-tool", day: at.day, thread, tool: callTool(part) });
      if (subagent) {
        const key = short(subagent);
        if (request.subagents.includes(key)) continue;
        request.subagents.push(key);
        facts.push({
          type: "usage-session",
          day: request.day,
          via: VIA,
          project: project(),
          thread: "subagent",
        });
        if (request.subagents.length === 1 && !request.system) {
          facts.push({
            type: "usage-turn",
            day: request.day,
            via: VIA,
            project: project(),
            thread: "main",
            withSubagents: 1,
          });
        }
      } else if (!request.system) {
        facts.push({
          type: "usage-turn",
          day: request.day,
          via: VIA,
          project: project(),
          thread: "main",
          toolCalls: 1,
        });
      }
    }
    return facts;
  };

  /** A whole request at `index`: new ones start a turn, known ones add only what grew. */
  const whole = (index: number, value: unknown): Fact[] => {
    if (!isRecord(value) || typeof value.requestId !== "string" || !value.requestId) return [];
    const id = threadHash(value.requestId);
    state.ids[index] = id;
    const facts: Fact[] = [];
    let request = state.requests[id];
    if (request === undefined) {
      const start = instantOf(value.timestamp);
      if (start === undefined) return [];
      request = {
        day: start.day,
        hour: start.hour,
        ms: start.ms,
        model: "unknown",
        system: value.isSystemInitiated === true,
        active: activeGap(state.at, start.ms),
        out: 0,
        totals: {},
        calls: 0,
        ended: false,
        tools: [],
        subagents: [],
      };
      state.requests[id] = request;
      if (state.at === undefined || start.ms > state.at) state.at = start.ms;
      if (!request.system) {
        facts.push(
          {
            type: "usage-turn",
            day: start.day,
            via: VIA,
            project: project(),
            thread: "main",
            turns: 1,
          },
          { type: "usage-hour", day: start.day, hour: start.hour, thread: "main", turns: 1 },
        );
      }
    }
    // The result names the model the tokens after it are counted under.
    for (const name of ["modelId", "result", "completionTokens", "modelTotals"]) {
      facts.push(...field(request, name, value[name]));
    }
    facts.push(
      ...parts(request, value.response),
      ...field(request, "modelState", value.modelState),
    );
    return facts;
  };

  /** Requests `values` from `from` on, the list cut there first. */
  const requests = (from: number, values: unknown): Fact[] => {
    state.ids.length = Math.min(state.ids.length, from);
    if (!Array.isArray(values)) return [];
    return values.flatMap((value, offset) => whole(from + offset, value));
  };

  const provisionalUsage = (): Fact[] =>
    Object.values(state.requests).flatMap((request): Fact[] => {
      const inferred =
        request.calls === 0 && (request.out > 0 || Object.keys(request.totals).length > 0);
      if (!inferred && request.out === 0) return [];
      const facts: Fact[] = [
        tokens(
          { ...request, active: inferred ? request.active : 0 },
          request.model,
          { input: 0, cacheRead: 0, output: request.out },
          inferred ? 1 : 0,
        ),
      ];
      if (inferred) {
        facts.push({
          type: "usage-hour",
          day: request.day,
          hour: request.hour,
          thread: "main",
          requests: 1,
        });
      }
      return facts;
    });

  return { whole, requests, field, parts, provisionalUsage };
};

/**
 * VS Code's chat session log, one file per session. The session counts once, from its first line;
 * a request is a turn unless VS Code started it, timed to when its response settled and
 * interrupted when cancelled; its tool calls count under their tool ids, an MCP server's as
 * `mcp:<server>`, and a subagent's on the subagent thread.
 */
export const copilotChatTranscripts: TranscriptFormat<CopilotChatState> = {
  markers: ['"kind":0', '"k":["requests"', '"k":["workingDirectory"]'],
  initial: () => ({ ids: [], requests: {} }),
  skip: (_line, state) => state.valid === false,
  provisional: (state) => reader(state).provisionalUsage(),
  parse(line, state, place) {
    const entry = jsonRecord(line);
    if (state.valid === false || !entry) return [];
    const read = reader(state);

    if (entry.kind === 0) {
      const session = isRecord(entry.v) ? entry.v : undefined;
      const start = instantOf(session?.creationDate);
      if (
        state.valid !== undefined ||
        session?.version !== 3 ||
        typeof session.sessionId !== "string" ||
        !session.sessionId ||
        start === undefined
      ) {
        state.valid = state.valid ?? false;
        return [];
      }
      state.valid = true;
      state.day = start.day;
      state.threadId = threadHash(session.sessionId);
      state.project = projectOfUri(session.workingDirectory, place);
      return [
        { type: "session", day: start.day, via: VIA },
        { type: "usage-session", day: start.day, via: VIA, project: state.project, thread: "main" },
        ...read.requests(0, session.requests),
      ];
    }
    if (state.valid === undefined) state.valid = false;
    if (!state.valid || !Array.isArray(entry.k)) return [];
    const [top, index, name] = entry.k as unknown[];

    if (top === "workingDirectory") {
      if (entry.kind === 1) state.project = projectOfUri(entry.v, place);
      return [];
    }
    if (top !== "requests") return [];
    if (entry.k.length === 1) {
      if (entry.kind === 1) return read.requests(0, entry.v);
      if (entry.kind === 2) {
        const from = typeof entry.i === "number" ? entry.i : state.ids.length;
        return read.requests(from, entry.v);
      }
      return [];
    }
    if (typeof index !== "number") return [];
    if (entry.k.length === 2) return entry.kind === 1 ? read.whole(index, entry.v) : [];
    const id = state.ids[index];
    const request = id === undefined ? undefined : state.requests[id];
    if (request === undefined || typeof name !== "string") return [];
    if (name === "response") {
      if (entry.k.length !== 3 || (entry.kind !== 1 && entry.kind !== 2)) return [];
      return read.parts(request, entry.v);
    }
    return entry.k.length === 3 && entry.kind === 1 ? read.field(request, name, entry.v) : [];
  },
};
