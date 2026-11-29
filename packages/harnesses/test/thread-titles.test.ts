import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { findCanary } from "@loadsheet/fixtures";
import { foldFacts, threadHash, threadTitle, type Fact, type Place } from "@loadsheet/kit";
import { readTranscript } from "@loadsheet/kit/node";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { claudeTranscripts, codexTranscripts } from "../src/index.ts";

const place: Place = { home: "/home/jo", env: {} };
const SESSION_ID = "0b6f2d3e-secret-session";

let dir: string;
beforeEach(async () => {
  dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "loadsheet-thread-titles-"));
});
afterEach(async () => {
  await NodeFSP.rm(dir, { recursive: true, force: true });
});

const read = async (
  lines: unknown[],
  format: typeof claudeTranscripts | typeof codexTranscripts,
): Promise<Fact[]> => {
  const path = NodePath.join(dir, "transcript.jsonl");
  await NodeFSP.writeFile(path, lines.map((value) => `${JSON.stringify(value)}\n`).join(""));
  const result = await readTranscript(path, format as typeof claudeTranscripts, undefined, {
    place,
  });
  return result!.records;
};

const titles = (facts: readonly Fact[]) =>
  facts.flatMap((fact) => (fact.type === "usage-title" ? [fact.title] : []));
const threadIds = (facts: readonly Fact[]) =>
  facts.flatMap((fact) => (fact.type === "usage-tokens" ? [fact.threadId] : []));

describe("threadTitle", () => {
  it("collapses whitespace and cuts a long title to 120 characters", () => {
    expect(threadTitle("  Fix\n the   build ")).toBe("Fix the build");
    const long = threadTitle("a".repeat(200))!;
    expect(Array.from(long)).toHaveLength(120);
    expect(long.endsWith("…")).toBe(true);
    expect(threadTitle("   ")).toBeUndefined();
    expect(threadTitle(3)).toBeUndefined();
  });
});

describe("Claude Code thread titles", () => {
  const line = (value: Record<string, unknown>) => ({
    entrypoint: "cli",
    version: "2.1.0",
    cwd: "/home/jo/work/app",
    sessionId: SESSION_ID,
    ...value,
  });
  const reply = (id: string, timestamp: string, extra: Record<string, unknown> = {}) =>
    line({
      type: "assistant",
      timestamp,
      message: {
        model: "claude-opus-5-5",
        id,
        content: [],
        usage: { input_tokens: 10, output_tokens: 5 },
      },
      ...extra,
    });
  const aiTitle = (title: string) => ({ type: "ai-title", aiTitle: title, sessionId: SESSION_ID });
  const customTitle = (title: string) => ({
    type: "custom-title",
    customTitle: title,
    sessionId: SESSION_ID,
  });

  it("names the thread by the user's title over the one Claude Code wrote", async () => {
    const facts = await read(
      [
        line({
          type: "user",
          timestamp: "2026-03-02T10:00:00Z",
          message: { role: "user", content: "hi" },
        }),
        reply("a", "2026-03-02T10:00:05Z"),
        aiTitle("Written title"),
        customTitle("My   title"),
        aiTitle("A later written title"),
      ],
      claudeTranscripts,
    );
    expect(titles(facts)).toEqual(["Written title", "My title"]);
    const usage = foldFacts("claude-code", facts).usage!;
    expect(usage.titles).toEqual([
      { harness: "claude-code", id: threadHash(SESSION_ID), title: "My title" },
    ]);
    expect(usage.threads).toEqual([
      {
        day: "2026-03-02",
        harness: "claude-code",
        via: "cli",
        project: "~/work/app",
        id: threadHash(SESSION_ID),
        requests: 1,
        tokens: 15,
      },
    ]);
  });

  it("counts a subagent's requests in its session's thread, and keeps the id hashed", async () => {
    const facts = await read(
      [
        line({
          type: "user",
          timestamp: "2026-03-02T10:00:00Z",
          message: { role: "user", content: "hi" },
        }),
        reply("a", "2026-03-02T10:00:05Z"),
        reply("b", "2026-03-02T10:00:09Z", { isSidechain: true, agentId: "agent-1" }),
      ],
      claudeTranscripts,
    );
    expect(threadIds(facts)).toEqual([threadHash(SESSION_ID), threadHash(SESSION_ID)]);
    expect(findCanary(facts, [SESSION_ID, "secret-session"])).toEqual([]);
  });

  it("names no thread from a title line without its session", async () => {
    const facts = await read(
      [{ type: "custom-title", customTitle: "Orphan" }, aiTitle("")],
      claudeTranscripts,
    );
    expect(titles(facts)).toEqual([]);
  });
});

describe("Codex thread ids", () => {
  const meta = (payload: Record<string, unknown>) => ({
    timestamp: "2026-11-10T09:59:00.000Z",
    type: "session_meta",
    payload: {
      id: SESSION_ID,
      timestamp: "2026-11-10T09:59:00.000Z",
      cwd: "/home/jo/work/app",
      originator: "codex_cli_rs",
      cli_version: "0.171.0",
      source: "cli",
      ...payload,
    },
  });
  const steps = [
    {
      timestamp: "2026-11-10T10:00:00.000Z",
      type: "event_msg",
      payload: { type: "task_started", turn_id: "t", started_at: 1_794_304_800 },
    },
    {
      timestamp: "2026-11-10T10:00:00.000Z",
      type: "turn_context",
      payload: { cwd: "/home/jo/work/app", model: "gpt-6" },
    },
    {
      timestamp: "2026-11-10T10:00:05.000Z",
      type: "event_msg",
      payload: {
        type: "token_count",
        info: {
          total_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 10 },
          last_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 10 },
        },
      },
    },
  ];

  it("keys a session's requests by its hashed id", async () => {
    const facts = await read([meta({}), ...steps], codexTranscripts);
    expect(threadIds(facts)).toEqual([threadHash(SESSION_ID)]);
    expect(findCanary(facts, [SESSION_ID])).toEqual([]);
  });

  it("keys a subagent's requests by its parent's thread", async () => {
    const facts = await read(
      [
        meta({
          id: "child-id",
          source: { subagent: { thread_spawn: { parent_thread_id: "parent-id" } } },
          thread_source: "subagent",
        }),
        ...steps,
      ],
      codexTranscripts,
    );
    expect(threadIds(facts)).toEqual([threadHash("parent-id")]);
  });
});
