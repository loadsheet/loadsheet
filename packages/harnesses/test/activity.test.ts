import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { findCanary } from "@loadsheet/fixtures";
import { foldFacts, threadHash, type Fact, type Place } from "@loadsheet/kit";
import { readTranscript } from "@loadsheet/kit/node";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { claudeTranscripts, codexTranscripts } from "../src/index.ts";

const place: Place = { home: "/home/jo", env: {} };
const SESSION_ID = "0b6f2d3e-secret-session";
const at = (iso: string) => Date.parse(iso) / 1000;

let dir: string;
beforeEach(async () => {
  dir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "loadsheet-activity-"));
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

describe("Claude Code activity", () => {
  const line = (value: Record<string, unknown>) => ({
    entrypoint: "cli",
    version: "2.1.0",
    cwd: "/home/jo/work/app",
    sessionId: SESSION_ID,
    ...value,
  });
  const reply = (
    id: string,
    timestamp: string,
    content: unknown[] = [],
    extra: Record<string, unknown> = {},
  ) =>
    line({
      type: "assistant",
      timestamp,
      message: {
        model: "claude-opus-5-5",
        id,
        content,
        usage: { input_tokens: 10, output_tokens: 5 },
      },
      ...extra,
    });
  const prompt = line({
    type: "user",
    timestamp: "2026-03-02T10:00:00Z",
    message: { role: "user", content: "hi" },
  });
  const call = (id: string, type: string) => ({
    type: "tool_use",
    id,
    name: "Agent",
    input: { subagent_type: type, description: "Look around", prompt: "secret prompt" },
  });
  const result = (toolUseId: string, toolUseResult: Record<string, unknown>) =>
    line({
      type: "user",
      timestamp: "2026-03-02T10:20:00Z",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: toolUseId, content: "secret answer" }],
      },
      toolUseResult,
    });

  it("keeps each conversation's runs and names a subagent by the type its call asked for", async () => {
    const facts = await read(
      [
        prompt,
        reply("a", "2026-03-02T10:00:05Z"),
        reply("b", "2026-03-02T10:00:06Z", [call("toolu_1", "Explore")]),
        reply("c", "2026-03-02T10:00:09Z", [], { isSidechain: true, agentId: "agent-1" }),
        reply("d", "2026-03-02T10:02:00Z", [], { isSidechain: true, agentId: "agent-1" }),
        result("toolu_1", { agentId: "agent-1", status: "async_launched" }),
        reply("e", "2026-03-02T10:30:00Z"),
      ],
      claudeTranscripts,
    );
    const usage = foldFacts("claude-code", facts).usage!;
    const id = threadHash(SESSION_ID);
    const agent = threadHash("agent-1");
    expect(usage.activity).toEqual([
      {
        harness: "claude-code",
        id,
        via: "cli",
        project: "~/work/app",
        model: "claude-opus-5-5",
        runs: [
          at("2026-03-02T10:00:05Z"),
          at("2026-03-02T10:00:06Z"),
          2,
          at("2026-03-02T10:30:00Z"),
          at("2026-03-02T10:30:00Z"),
          1,
        ],
      },
      {
        harness: "claude-code",
        id,
        via: "cli",
        agent,
        project: "~/work/app",
        model: "claude-opus-5-5",
        runs: [at("2026-03-02T10:00:09Z"), at("2026-03-02T10:02:00Z"), 2],
      },
    ]);
    expect(usage.agents).toEqual([{ harness: "claude-code", id, agent, type: "Explore" }]);
    expect(findCanary(facts, [SESSION_ID, "agent-1", "toolu_1", "Look around", "secret"])).toEqual(
      [],
    );
  });

  it("takes a finished subagent's type from its result", async () => {
    const facts = await read(
      [
        prompt,
        reply("b", "2026-03-02T10:00:06Z", [call("toolu_1", "general-purpose")]),
        result("toolu_1", { agentId: "agent-2", agentType: "Plan" }),
      ],
      claudeTranscripts,
    );
    expect(foldFacts("claude-code", facts).usage!.agents).toEqual([
      {
        harness: "claude-code",
        id: threadHash(SESSION_ID),
        agent: threadHash("agent-2"),
        type: "Plan",
      },
    ]);
  });
});

describe("Codex activity", () => {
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

  it("puts a session's requests on its thread's main lane", async () => {
    const usage = foldFacts("codex", await read([meta({}), ...steps], codexTranscripts)).usage!;
    const t = at("2026-11-10T10:00:05.000Z");
    expect(usage.activity).toEqual([
      {
        harness: "codex",
        id: threadHash(SESSION_ID),
        via: "codex_cli_rs",
        project: "~/work/app",
        model: "gpt-6",
        runs: [t, t, 1],
      },
    ]);
    expect(usage.agents).toBeUndefined();
  });

  it("puts a spawned session on its parent's thread, typed by its role", async () => {
    const facts = await read(
      [
        meta({
          id: "child-id",
          source: {
            subagent: { thread_spawn: { parent_thread_id: "parent-id", agent_role: "explorer" } },
          },
          thread_source: "subagent",
        }),
        ...steps,
      ],
      codexTranscripts,
    );
    const usage = foldFacts("codex", facts).usage!;
    const id = threadHash("parent-id");
    const agent = threadHash("child-id");
    expect(usage.activity?.map((cell) => [cell.id, cell.agent])).toEqual([[id, agent]]);
    expect(usage.agents).toEqual([{ harness: "codex", id, agent, type: "explorer" }]);
    expect(findCanary(facts, ["child-id", "parent-id"])).toEqual([]);
  });
});
