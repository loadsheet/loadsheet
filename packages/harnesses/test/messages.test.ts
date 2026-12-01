import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { CANARY } from "@loadsheet/fixtures";
import type { Place } from "@loadsheet/kit";
import { threadHash } from "@loadsheet/kit";
import { readMessages, type Message, type SessionMessages } from "@loadsheet/kit/messages";
import { readTranscript } from "@loadsheet/kit/node";
import { describe, expect, it } from "vite-plus/test";
import { claudeTranscripts } from "../src/index.ts";
import { claudeMessages } from "../src/messages.ts";

// An invented session, written by hand: one line of each kind in a main transcript, the subagent
// it started, a second session T3 Code drove, and a third with Claude Code's queue records. No
// line comes from a real transcript.
const CONFIG = NodePath.join(import.meta.dirname, "fixtures/messages");
const PROJECT = NodePath.join(CONFIG, "projects/-home-user-site");
const SESSION = "5e55a000-0000-4000-8000-00000000000a";
const DRIVEN = "5e55b000-0000-4000-8000-00000000000b";
const QUEUED = "5e55c000-0000-4000-8000-00000000000c";
const AGENT = "a1b2c3d4e5f60718";
const QUEUE_FILE = NodePath.join(PROJECT, `${QUEUED}.jsonl`);
const FILES = [
  NodePath.join(PROJECT, `${SESSION}.jsonl`),
  NodePath.join(PROJECT, SESSION, "subagents", `agent-${AGENT}.jsonl`),
  NodePath.join(PROJECT, `${DRIVEN}.jsonl`),
];
const PLACE: Place = { home: "/home/user", env: { CLAUDE_CONFIG_DIR: CONFIG } };
const SINCE = Date.parse("2026-01-10T00:00:00.000Z");
const UNTIL = Date.parse("2026-01-11T00:00:00.000Z");

const walk = async (since = SINCE, until = UNTIL) => {
  const sessions: SessionMessages[] = [];
  for await (const session of readMessages({
    place: PLACE,
    formats: [claudeMessages],
    since,
    until,
  })) {
    sessions.push(session);
  }
  return sessions;
};
const textOf = (message: Message) => (message.by === "harness" ? undefined : message.text);
/** Who wrote a message, and its text: all of it for what the user typed, else how it starts. */
const told = (message: Message) => {
  const { id: _id, at: _at, ...rest } = message;
  if (rest.by === "harness") return [rest] as const;
  const { text, ...by } = rest;
  return [by, by.by === "user" && by.kind !== "prompt" ? text : text.split(" ")[0]] as const;
};
const find = (sessions: readonly SessionMessages[], thread: string, child: boolean) =>
  sessions.find((session) => session.thread === threadHash(thread) && session.child === child)!;
const parse = (record: object, path = FILES[0]!) =>
  claudeMessages.parse(JSON.stringify(record), claudeMessages.initial(), {
    place: PLACE,
    source: claudeMessages.fromPath!(path),
  });
/** Parses one line after another of the same file, as the walk does. */
const reader = (path = FILES[0]!) => {
  const state = claudeMessages.initial();
  const context = { place: PLACE, source: claudeMessages.fromPath!(path) };
  return (record: object) => claudeMessages.parse(JSON.stringify(record), state, context);
};
const USER = { by: "user", kind: "prompt" } as const;
const HARNESS_KEYS = ["at", "by", "id", "reason"];
const harness = (reason: string) => [{ by: "harness", reason }] as const;

describe("claudeMessages", () => {
  it("says who wrote each line of the main conversation", async () => {
    const main = find(await walk(), SESSION, false);
    expect(main).toMatchObject({ harness: "claude-code", via: "cli", project: "~/site" });
    expect(main.agent).toBeUndefined();
    expect(main.messages.map(told)).toEqual([
      [USER, "CANARY-LS-prompt"],
      [USER, ""],
      harness("compaction"),
      harness("meta"),
      harness("origin"),
      harness("tool-result"),
      harness("empty"),
      harness("wrapper"),
      harness("peer"),
      harness("interrupt"),
      [{ by: "wake", kind: "task" }, "<task-notification>CANARY-LS-wake"],
      [{ by: "agent", kind: "brief", call: threadHash("toolu_02") }, "CANARY-LS-brief"],
      [
        { by: "agent", kind: "result", call: threadHash("toolu_02"), agent: threadHash(AGENT) },
        "CANARY-LS-result",
      ],
      [{ by: "agent", kind: "prompt" }, "Delegated"],
      // A line no rule recognises is the user's.
      [USER, "CANARY-LS-unknown"],
      // Typed while the agent worked: an attachment, the second with an image beside its text.
      [{ by: "user", kind: "queued" }, "CANARY-LS-queued also update the changelog"],
      [{ by: "user", kind: "queued" }, "CANARY-LS-queued and match this screenshot"],
      // A notification Claude Code queued the same way.
      [{ by: "wake", kind: "task" }, "<task-notification>CANARY-LS-wake"],
      // A slash command with arguments, the expansion Claude Code wrote for it, one with none
      // and its output, then a shell line and its output.
      [{ by: "user", kind: "command" }, "/deploy CANARY-LS-args staging --dry-run"],
      harness("meta"),
      [{ by: "user", kind: "command" }, "/clear"],
      harness("wrapper"),
      [{ by: "user", kind: "command" }, "!ls CANARY-LS-shell"],
      harness("wrapper"),
      // Two subagents with the same brief, and each one's result.
      [{ by: "agent", kind: "brief", call: threadHash("toolu_04") }, "CANARY-LS-brief"],
      [{ by: "agent", kind: "brief", call: threadHash("toolu_05") }, "CANARY-LS-brief"],
      [
        {
          by: "agent",
          kind: "result",
          call: threadHash("toolu_04"),
          agent: threadHash("b1b2c3d4e5f60718"),
        },
        "CANARY-LS-result",
      ],
      [
        {
          by: "agent",
          kind: "result",
          call: threadHash("toolu_05"),
          agent: threadHash("c1b2c3d4e5f60718"),
        },
        "CANARY-LS-result",
      ],
      // A background subagent: its brief, and the notice that it started, which is no result.
      [{ by: "agent", kind: "brief", call: threadHash("toolu_07") }, "CANARY-LS-brief"],
      harness("tool-result"),
      // A tool result that names a subagent and answers no Agent call of this transcript.
      harness("tool-result"),
    ]);
    expect(main.lastReply?.text).toBe("CANARY-LS-reply Done for now.");
  });

  it("hands out no text for a line Claude Code wrote", async () => {
    const sessions = await walk();
    for (const message of sessions.flatMap((session) => session.messages)) {
      if (message.by === "harness") expect(Object.keys(message).sort()).toEqual(HARNESS_KEYS);
    }
    const text = JSON.stringify(sessions);
    for (const kind of ["summary", "meta", "origin", "wrapper", "peer", "stdout"]) {
      expect(text, kind).not.toContain(`${CANARY}-${kind}`);
    }
    expect(text).not.toContain("Request interrupted");
  });

  it("reads a tool's input and output from no line", async () => {
    const text = JSON.stringify(await walk());
    expect(text).not.toContain("CANARY-LS-tool-input");
    expect(text).not.toContain("CANARY-LS-tool-output");
    expect(text).not.toContain("CANARY-LS-synthetic");
  });

  it("takes of a line with two tool results only the one that answers the Agent call", async () => {
    const results = find(await walk(), SESSION, false).messages.filter(
      (message) => message.by === "agent" && message.kind === "result",
    );
    expect(results.map(textOf)).toEqual([
      "CANARY-LS-result There are 12 pages under docs.",
      "CANARY-LS-result Every link resolves.",
      "CANARY-LS-result Two links are broken.",
    ]);
  });

  it("tells two subagents with the same brief apart, and joins each to its result", async () => {
    const messages = find(await walk(), SESSION, false).messages;
    const briefs = messages.filter(
      (message) =>
        message.by === "agent" &&
        message.kind === "brief" &&
        message.text === "CANARY-LS-brief Check that every link on the page resolves.",
    );
    expect(briefs).toHaveLength(2);
    expect(new Set(briefs.map((brief) => brief.id)).size).toBe(2);
    const answers = briefs.map((brief) => {
      const call = brief.by === "agent" && brief.kind === "brief" ? brief.call : undefined;
      const result = messages.find(
        (message) => message.by === "agent" && message.kind === "result" && message.call === call,
      );
      return result?.by === "agent" && result.kind === "result"
        ? [result.agent, result.text]
        : undefined;
    });
    expect(answers).toEqual([
      [threadHash("b1b2c3d4e5f60718"), "CANARY-LS-result Every link resolves."],
      [threadHash("c1b2c3d4e5f60718"), "CANARY-LS-result Two links are broken."],
    ]);
  });

  it("gives every message and reply an id of its own, the same in every walk", async () => {
    const ids = (sessions: readonly SessionMessages[]) =>
      sessions.flatMap((session) => [
        ...session.messages.map((message) => message.id),
        ...(session.lastReply ? [session.lastReply.id] : []),
      ]);
    const first = ids(await walk());
    // 31 messages and a reply in the main conversation, 2 and 1 in its subagent's, 3 and 1 in the
    // driven one, 5 and 1 in the one with queue records.
    expect(first).toHaveLength(45);
    expect(new Set(first).size).toBe(first.length);
    expect(ids(await walk())).toEqual(first);
    for (const id of first) expect(id).toMatch(/^[0-9a-f]{16}$/u);
    // A narrower window gives the lines it holds the ids the wider one gave them.
    const late = ids(await walk(Date.parse("2026-01-10T10:14:41.000Z")));
    expect(late.length).toBeGreaterThan(0);
    expect(first).toEqual(expect.arrayContaining(late));
  });

  it("hashes a line's own id, and the block's index where a line holds several briefs", () => {
    const line = {
      type: "assistant",
      uuid: "0d000000-0000-4000-8000-000000000001",
      sessionId: SESSION,
      entrypoint: "cli",
      timestamp: "2026-01-10T10:00:00.000Z",
      message: {
        role: "assistant",
        model: "claude-opus-5-5",
        content: [
          { type: "text", text: "On it." },
          { type: "tool_use", id: "toolu_a", name: "Agent", input: { prompt: "one" } },
          { type: "tool_use", id: "toolu_b", name: "Agent", input: { prompt: "two" } },
        ],
      },
    };
    expect(parse(line).map((said) => (said.message ?? said.reply)!.id)).toEqual([
      threadHash(line.uuid),
      threadHash(`${line.uuid}#1`),
      threadHash(`${line.uuid}#2`),
    ]);
    // A line with no id of its own still gets one, the same each time.
    const { uuid: _uuid, ...bare } = line;
    expect(parse(bare).map((said) => (said.message ?? said.reply)!.id)).toEqual(
      parse(bare).map((said) => (said.message ?? said.reply)!.id),
    );
  });

  it("gives a subagent a session of its own, with its brief and its result", async () => {
    const child = find(await walk(), SESSION, true);
    expect(child).toMatchObject({ via: "cli", project: "~/site", agent: threadHash(AGENT) });
    expect(child.messages.map(told)).toEqual([
      [{ by: "agent", kind: "brief" }, "CANARY-LS-brief"],
      harness("tool-result"),
    ]);
    expect(child.lastReply?.text).toBe("CANARY-LS-result There are 12 pages under docs.");
  });

  it("knows a child by its path when its lines do not say so", () => {
    const sub = NodePath.join(PROJECT, SESSION, "subagents", `agent-${AGENT}.jsonl`);
    expect(claudeMessages.fromPath!(sub)).toEqual({
      child: true,
      thread: threadHash(SESSION),
      agent: threadHash(AGENT),
    });
    expect(claudeMessages.fromPath!(FILES[0]!)).toEqual({
      child: false,
      thread: threadHash(SESSION),
    });
    // Its first message reads like any prompt: `isSidechain` alone makes it a brief, and so does
    // the path alone, on a line that names neither its session nor its subagent.
    const line = {
      type: "user",
      entrypoint: "cli",
      timestamp: "2026-01-10T10:00:00.000Z",
      message: { role: "user", content: "please fix the build" },
    };
    const [marked] = parse({ ...line, isSidechain: true, agentId: AGENT, sessionId: SESSION });
    expect(marked).toMatchObject({ child: true, message: { by: "agent", kind: "brief" } });
    const [placed] = parse(line, sub);
    expect(placed).toMatchObject({
      child: true,
      thread: threadHash(SESSION),
      agent: threadHash(AGENT),
      message: { by: "agent", kind: "brief", text: "please fix the build" },
    });
    expect(parse(line)[0]).toMatchObject({ child: false, message: USER });
  });

  it("calls no line of a subagent's file the user's", () => {
    const sub = NodePath.join(PROJECT, SESSION, "subagents", `agent-${AGENT}.jsonl`);
    const line = { entrypoint: "cli", timestamp: "2026-01-10T10:00:00.000Z" };
    const [command] = parse(
      { ...line, type: "user", message: { content: "<command-name>/clear</command-name>" } },
      sub,
    );
    expect(command!.message).toMatchObject({ by: "harness", reason: "wrapper" });
    const [queued] = parse(
      {
        ...line,
        type: "attachment",
        attachment: { type: "queued_command", prompt: "keep going", commandMode: "prompt" },
      },
      sub,
    );
    expect(queued!.message).toMatchObject({ by: "agent", kind: "prompt", text: "keep going" });
  });

  it("puts a line with no time in no window", () => {
    const line = {
      type: "user",
      sessionId: SESSION,
      entrypoint: "cli",
      message: { role: "user", content: "a prompt with no time" },
    };
    expect(parse(line)).toEqual([]);
    expect(parse({ ...line, timestamp: "2026-01-10T10:00:00.000Z" })).toHaveLength(1);
  });

  it("tells a brief and a notification from a prompt in a session T3 Code drove", async () => {
    const driven = find(await walk(), DRIVEN, false);
    expect(driven.via).toBe("t3-code");
    expect(driven.messages.map(told)).toEqual([
      [{ by: "agent", kind: "prompt" }, "Act"],
      [{ by: "wake", kind: "pull" }, "Update"],
      [USER, "CANARY-LS-prompt"],
    ]);
  });

  it("counts the prompts the user wrote as the usage reader does", async () => {
    let spoke = 0;
    for (const path of FILES) {
      const read = await readTranscript(path, claudeTranscripts, undefined, { place: PLACE });
      for (const fact of [...read!.records, ...read!.tail]) {
        if (fact.type === "usage-turn" && fact.spoke) spoke += fact.spoke;
      }
    }
    const written = (await walk())
      // Where a prompt has a queue record the walk reads that, delivered or not; usage counts
      // user lines alone. Those sessions are compared below, with the queue's.
      .filter((session) => session.thread !== threadHash(QUEUED))
      .flatMap((session) => session.messages)
      // An image alone is the user's too, and usage counts no prompt with no text as written. A
      // command and a queued message are the user's, and usage counts neither as a prompt.
      .filter((message) => message.by === "user" && message.kind === "prompt" && message.text);
    expect(spoke).toBe(3);
    expect(written).toHaveLength(spoke);
  });

  it("hands the caller the text of a prompt", async () => {
    const prompts = (await walk())
      .flatMap((session) => session.messages)
      .filter((message) => message.by === "user")
      .map(textOf);
    expect(prompts).toContain(`${CANARY}-prompt rename the helper in the sidebar`);
  });

  it("holds no text in its state", () => {
    const state = claudeMessages.initial();
    for (const path of [...FILES, QUEUE_FILE]) {
      const context = { place: PLACE, source: claudeMessages.fromPath!(path) };
      for (const line of NodeFS.readFileSync(path, "utf8").split("\n")) {
        if (line) claudeMessages.parse(line, state, context);
        expect(JSON.stringify(state)).not.toContain(CANARY);
      }
    }
    // Of the prompt no line delivered it keeps a hash, and how many lines had no id of their own.
    expect(state).toEqual({
      via: "cli",
      folder: "~/site",
      bare: 5,
      queue: [threadHash(`${CANARY}-queued add a test for the parser`)],
    });
  });
});

describe("a prompt in Claude Code's queue", () => {
  const AT = Date.parse("2026-01-10T11:00:10.000Z");
  const queued = async (since?: number) => find(await walk(since), QUEUED, false).messages;

  it("comes out once, from its queue record, delivered or not", async () => {
    expect((await queued()).map((message) => [message.by, textOf(message), message.at])).toEqual([
      // The file's first prompt, from its user line: nothing before its enqueue says how the session started.
      ["user", `${CANARY}-prompt write the parser`, Date.parse("2026-01-10T11:00:00.020Z")],
      // Typed while the agent worked and never delivered.
      ["user", `${CANARY}-queued add a test for the parser`, AT],
      // Typed in the same millisecond and delivered four minutes later by an attachment: one message.
      ["user", `${CANARY}-queued and update the changelog`, AT],
      // Sent while the agent was idle, and delivered at once by a user line: one message.
      ["user", `${CANARY}-prompt now run the build`, Date.parse("2026-01-10T11:05:00.000Z")],
      // A notification stays a wake, read where it was delivered.
      [
        "wake",
        `<task-notification>${CANARY}-wake the build finished</task-notification>`,
        Date.parse("2026-01-10T11:06:00.000Z"),
      ],
    ]);
    expect((await queued()).map(({ id: _id, at: _at, ...by }) => by)).toMatchObject([
      USER,
      USER,
      USER,
      USER,
      { by: "wake", kind: "task" },
    ]);
  });

  it("gives two prompts with no id of their own, written in one millisecond, an id each, the same in every walk", async () => {
    const pair = (messages: readonly Message[]) =>
      messages.filter((message) => message.at === AT).map((message) => message.id);
    const first = pair(await queued());
    expect(first).toHaveLength(2);
    expect(first[0]).not.toBe(first[1]);
    expect(pair(await queued())).toEqual(first);
    // A window that starts at their own time finds them under the same ids.
    expect(pair(await queued(AT))).toEqual(first);
  });

  it("tells apart two files that name their session only by path", () => {
    const bare = {
      type: "user",
      entrypoint: "cli",
      timestamp: "2026-01-10T10:00:00.000Z",
      message: { role: "user", content: "start" },
    };
    const [one] = reader(NodePath.join(PROJECT, `${SESSION}.jsonl`))(bare);
    const [two] = reader(NodePath.join(PROJECT, `${DRIVEN}.jsonl`))(bare);
    expect(one!.thread).not.toBe(two!.thread);
    expect(one!.message!.id).not.toBe(two!.message!.id);
    // The same file read again gives the same id.
    expect(reader(NodePath.join(PROJECT, `${SESSION}.jsonl`))(bare)[0]!.message!.id).toBe(
      one!.message!.id,
    );
  });

  it("leaves a window that holds only the delivery empty of the prompt", async () => {
    // The attachment reached the disk at 11:04 with the enqueue's time, 11:00:10.
    const late = await queued(Date.parse("2026-01-10T11:03:00.000Z"));
    expect(late.map(textOf)).not.toContain(`${CANARY}-queued and update the changelog`);
  });

  it("falls back to the attachment when the file has no queue record for it", () => {
    const read = reader();
    const line = {
      type: "attachment",
      entrypoint: "cli",
      sessionId: SESSION,
      timestamp: "2026-01-10T10:00:00.000Z",
      attachment: { type: "queued_command", prompt: "keep going", commandMode: "prompt" },
    };
    expect(read(line)[0]!.message).toMatchObject({
      by: "user",
      kind: "queued",
      text: "keep going",
    });
    // With its enqueue before it, the enqueue is the message and the attachment adds none.
    const enqueue = {
      type: "queue-operation",
      operation: "enqueue",
      sessionId: SESSION,
      timestamp: "2026-01-10T10:01:00.000Z",
      content: "keep going",
    };
    expect(read(enqueue)[0]!.message).toMatchObject({ ...USER, text: "keep going" });
    expect(read({ ...line, timestamp: "2026-01-10T10:01:00.000Z" })).toEqual([]);
    // Each enqueue answers for one delivery.
    expect(read({ ...line, timestamp: "2026-01-10T10:02:00.000Z" })).toHaveLength(1);
  });

  it("reads no queue record in a subagent's file, and none that is not a prompt", () => {
    const enqueue = {
      type: "queue-operation",
      operation: "enqueue",
      sessionId: SESSION,
      timestamp: "2026-01-10T10:01:00.000Z",
    };
    const first = {
      type: "user",
      entrypoint: "cli",
      sessionId: SESSION,
      timestamp: "2026-01-10T10:00:00.000Z",
      message: { role: "user", content: "start" },
    };
    const sub = reader(NodePath.join(PROJECT, SESSION, "subagents", `agent-${AGENT}.jsonl`));
    sub(first);
    expect(sub({ ...enqueue, content: "keep going" })).toEqual([]);
    const main = reader();
    main(first);
    for (const content of [
      "<task-notification>done</task-notification>",
      "<command-name>/clear</command-name>",
      '<teammate-message teammate_id="a">hello</teammate-message>',
      "",
      undefined,
    ]) {
      expect(main({ ...enqueue, content }), String(content)).toEqual([]);
    }
    expect(main({ ...enqueue, operation: "remove", content: "keep going" })).toEqual([]);
  });
});

describe("a subagent that started", () => {
  const call = {
    type: "assistant",
    uuid: "0e000000-0000-4000-8000-000000000001",
    sessionId: SESSION,
    entrypoint: "cli",
    timestamp: "2026-01-10T10:00:00.000Z",
    message: {
      role: "assistant",
      model: "claude-opus-5-5",
      content: [{ type: "tool_use", id: "toolu_t", name: "Agent", input: { prompt: "look" } }],
    },
  };
  const answer = (status: string | undefined) => ({
    type: "user",
    uuid: "0e000000-0000-4000-8000-000000000002",
    sessionId: SESSION,
    entrypoint: "cli",
    timestamp: "2026-01-10T10:00:01.000Z",
    toolUseResult: { ...(status === undefined ? {} : { status }), agentId: "d1b2c3d4e5f60718" },
    message: {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_t",
          content: [{ type: "text", text: "Spawned successfully. agent_id: internal-7" }],
        },
      ],
    },
  });

  it.each(["teammate_spawned", "async_launched", "remote_launched", undefined])(
    "is not its result: status %s",
    (status) => {
      const read = reader();
      read(call);
      const [line] = read(answer(status));
      expect(line!.message).toMatchObject({ by: "harness", reason: "tool-result" });
      expect(Object.keys(line!.message!).sort()).toEqual(HARNESS_KEYS);
    },
  );

  it("has a result once it has finished", () => {
    const read = reader();
    read(call);
    expect(read(answer("completed"))[0]!.message).toMatchObject({
      by: "agent",
      kind: "result",
      call: threadHash("toolu_t"),
      agent: threadHash("d1b2c3d4e5f60718"),
    });
  });
});

describe("a command Claude Code marked meta", () => {
  const line = (content: string, isMeta: boolean) => ({
    type: "user",
    sessionId: SESSION,
    entrypoint: "cli",
    timestamp: "2026-01-10T10:00:00.000Z",
    ...(isMeta ? { isMeta } : {}),
    message: { role: "user", content },
  });
  const WRAPPER =
    "<command-message>ultrareview</command-message>\n<command-name>/ultrareview</command-name>\n<command-args>the diff</command-args>";
  const COMMAND = { by: "user", kind: "command", text: "/ultrareview the diff" };

  it("is the user's command, when the line itself is the command", () => {
    expect(reader()(line(WRAPPER, true))[0]!.message).toMatchObject(COMMAND);
  });

  it("comes out once when a plain line and a meta line both hold it", () => {
    const read = reader();
    expect(read(line(WRAPPER, false))[0]!.message).toMatchObject(COMMAND);
    const [twin] = read(line(WRAPPER, true));
    expect(twin!.message).toMatchObject({ by: "harness", reason: "meta" });
    expect(Object.keys(twin!.message!).sort()).toEqual(HARNESS_KEYS);
    // Typed again after another line, it is a command again.
    read(line("<local-command-stdout>done</local-command-stdout>", false));
    expect(read(line(WRAPPER, true))[0]!.message).toMatchObject(COMMAND);
  });

  it("leaves a skill's body, and a shell line marked meta, the harness's", () => {
    const read = reader();
    for (const body of ["# Review\nRead the diff and report.", "<bash-input>ls</bash-input>"]) {
      const [said] = read(line(body, true));
      expect(said!.message).toMatchObject({ by: "harness", reason: "meta" });
      expect(Object.keys(said!.message!).sort()).toEqual(HARNESS_KEYS);
    }
  });
});

describe("@loadsheet/harnesses/messages", () => {
  const dist = NodePath.join(import.meta.dirname, "../dist");

  // Runs on the built package, so `pnpm build` comes first.
  it("is in no chunk the package's other entries load", () => {
    const reached = new Set<string>();
    const reach = (file: string) => {
      if (reached.has(file)) return;
      reached.add(file);
      const source = NodeFS.readFileSync(NodePath.join(dist, file), "utf8");
      for (const [, next] of source.matchAll(/from\s*"\.\/([^"]+)"|import\("\.\/([^"]+)"\)/gu)) {
        if (next) reach(next);
      }
    };
    reach("index.mjs");
    reach("locations.mjs");
    expect([...reached]).not.toContain("messages.mjs");
    for (const file of reached) {
      const source = NodeFS.readFileSync(NodePath.join(dist, file), "utf8");
      expect(source, file).not.toContain("claudeMessages");
      expect(source, file).not.toContain("codexMessages");
    }
    const entry = NodeFS.readFileSync(NodePath.join(dist, "messages.mjs"), "utf8");
    expect(entry).toContain("claudeMessages");
    expect(entry).toContain("codexMessages");
  });
});
