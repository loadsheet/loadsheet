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

  it("names the subagent that opened a subagent, from the line Claude Code ends its answer with", async () => {
    // Each subagent's lines are a file of their own; only the opener's file names what it opened.
    const side = (agentId: string) => ({ isSidechain: true, agentId });
    const answer = (toolUseId: string, content: unknown) =>
      line({
        type: "user",
        timestamp: "2026-03-02T10:10:00Z",
        message: {
          role: "user",
          content: [{ type: "tool_result", tool_use_id: toolUseId, content }],
        },
        ...side("agent-a"),
      });
    const facts = [
      ...(await read(
        [
          prompt,
          reply("a", "2026-03-02T10:00:05Z", [call("toolu_1", "Explore")]),
          result("toolu_1", { agentId: "agent-a", agentType: "Explore" }),
        ],
        claudeTranscripts,
      )),
      ...(await read(
        [
          reply("b", "2026-03-02T10:01:00Z", [call("toolu_2", "Plan")], side("agent-a")),
          reply(
            "c",
            "2026-03-02T10:01:05Z",
            [{ type: "tool_use", id: "toolu_3", name: "Bash", input: { command: "secret" } }],
            side("agent-a"),
          ),
          // A command's output is no subagent's answer, whatever it prints.
          answer("toolu_3", "secret output\nagentId: agent-decoy (secret)"),
          answer("toolu_2", [
            { type: "text", text: "secret answer\nagentId: agent-quoted (secret)" },
            { type: "text", text: "agentId: agent-b (secret hint)\n<usage>secret</usage>" },
          ]),
          reply("d", "2026-03-02T10:12:00Z", [], side("agent-a")),
        ],
        claudeTranscripts,
      )),
      ...(await read([reply("e", "2026-03-02T10:02:00Z", [], side("agent-b"))], claudeTranscripts)),
    ];
    const usage = foldFacts("claude-code", facts).usage!;
    const id = threadHash(SESSION_ID);
    const [a, b] = [threadHash("agent-a"), threadHash("agent-b")];
    expect(usage.activity?.map((cell) => [cell.id, cell.agent])).toEqual([
      [id, undefined],
      [id, a],
      [id, b],
    ]);
    expect(usage.agents).toEqual(
      [
        { harness: "claude-code", id, agent: a, type: "Explore" },
        { harness: "claude-code", id, agent: b, type: "Plan", parent: a },
      ].sort((x, y) => (x.agent < y.agent ? -1 : 1)),
    );
    expect(
      findCanary(facts, [
        SESSION_ID,
        "agent-a",
        "agent-b",
        "agent-decoy",
        "agent-quoted",
        "secret",
      ]),
    ).toEqual([]);
  });

  it("names no opener for a subagent whose answer ends without that line", async () => {
    const facts = await read(
      [
        reply("b", "2026-03-02T10:01:00Z", [call("toolu_2", "Plan")], {
          isSidechain: true,
          agentId: "agent-a",
        }),
        line({
          type: "user",
          timestamp: "2026-03-02T10:10:00Z",
          message: {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "toolu_2", content: "secret answer" }],
          },
          isSidechain: true,
          agentId: "agent-a",
        }),
      ],
      claudeTranscripts,
    );
    expect(foldFacts("claude-code", facts).usage!.agents).toBeUndefined();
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

  it("keeps a subagent's subagent on the thread the user started, opened by the one between", async () => {
    const spawned = (id: string, parent: string, depth: number, more: Record<string, unknown>) =>
      meta({
        id,
        source: { subagent: { thread_spawn: { parent_thread_id: parent, depth } } },
        thread_source: "subagent",
        ...more,
      });
    const nested = async (more: Record<string, unknown>) => {
      const facts = [
        ...(await read(
          [meta({ id: "root-id", session_id: "root-id" }), ...steps],
          codexTranscripts,
        )),
        ...(await read(
          [spawned("a-id", "root-id", 1, { session_id: "root-id" }), ...steps],
          codexTranscripts,
        )),
        ...(await read([spawned("b-id", "a-id", 2, more), ...steps], codexTranscripts)),
      ];
      expect(findCanary(facts, ["root-id", "a-id", "b-id"])).toEqual([]);
      const usage = foldFacts("codex", facts).usage!;
      return {
        lanes: usage.activity?.map((cell) => [cell.id, cell.agent]),
        agents: usage.agents,
      };
    };
    const [root, a, b] = ["root-id", "a-id", "b-id"].map(threadHash) as [string, string, string];
    // `session_id` is the id of the thread at the root, whatever opened this one.
    expect(await nested({ session_id: "root-id" })).toEqual({
      lanes: [
        [root, undefined],
        [root, a],
        [root, b],
      ].sort(([, x], [, y]) => (x === undefined ? -1 : y === undefined ? 1 : x < y ? -1 : 1)),
      agents: [{ harness: "codex", id: root, agent: b, parent: a }],
    });
    // A rollout that names no root, or its own id as an older Codex wrote, stays on its opener.
    for (const more of [{}, { session_id: "b-id" }])
      expect(await nested(more)).toEqual({
        lanes: [
          [a, b],
          [root, undefined],
          [root, a],
        ].sort(([x], [y]) => (x! < y! ? -1 : x! > y! ? 1 : 0)),
        agents: undefined,
      });
  });
});
