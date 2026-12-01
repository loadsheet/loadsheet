import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { CANARY } from "@loadsheet/fixtures";
import type { Message, Place, SessionMessages } from "@loadsheet/kit";
import { threadHash } from "@loadsheet/kit";
import { readMessages, readTranscript } from "@loadsheet/kit/node";
import { describe, expect, it } from "vite-plus/test";
import { claudeTranscripts } from "../src/index.ts";
import { claudeMessages } from "../src/messages.ts";

// An invented session, written by hand: one line of each kind in a main transcript, the subagent
// it started, and a second session T3 Code drove. No line comes from a real transcript.
const CONFIG = NodePath.join(import.meta.dirname, "fixtures/messages");
const PROJECT = NodePath.join(CONFIG, "projects/-home-user-site");
const SESSION = "5e55a000-0000-4000-8000-00000000000a";
const DRIVEN = "5e55b000-0000-4000-8000-00000000000b";
const AGENT = "a1b2c3d4e5f60718";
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
/** Who wrote a message, and how its text starts. */
const told = (message: Message) => {
  const { at: _at, text, ...by } = message;
  return [by, text.split(" ")[0]] as const;
};
const find = (sessions: readonly SessionMessages[], thread: string, child: boolean) =>
  sessions.find((session) => session.thread === threadHash(thread) && session.child === child)!;

describe("claudeMessages", () => {
  it("says who wrote each line of the main conversation", async () => {
    const main = find(await walk(), SESSION, false);
    expect(main).toMatchObject({ harness: "claude-code", via: "cli", project: "~/site" });
    expect(main.agent).toBeUndefined();
    expect(main.messages.map(told)).toEqual([
      [{ by: "user" }, "CANARY-LS-prompt"],
      [{ by: "user" }, ""],
      [{ by: "harness", reason: "compaction" }, "CANARY-LS-summary"],
      [{ by: "harness", reason: "meta" }, "CANARY-LS-meta"],
      [{ by: "harness", reason: "origin" }, "CANARY-LS-origin"],
      [{ by: "harness", reason: "tool-result" }, ""],
      [{ by: "harness", reason: "empty" }, ""],
      [{ by: "harness", reason: "wrapper" }, "<system-reminder>CANARY-LS-wrapper"],
      [{ by: "harness", reason: "peer" }, "<teammate-message"],
      [{ by: "harness", reason: "interrupt" }, "[Request"],
      [{ by: "wake", kind: "task" }, "<task-notification>CANARY-LS-wake"],
      [{ by: "agent", kind: "brief" }, "CANARY-LS-brief"],
      [{ by: "agent", kind: "result" }, "CANARY-LS-result"],
      [{ by: "agent" }, "Delegated"],
      // A line no rule recognises is the user's.
      [{ by: "user" }, "CANARY-LS-unknown"],
    ]);
    expect(main.reply?.text).toBe("CANARY-LS-reply Done for now.");
  });

  it("reads a tool's input and output from no line", async () => {
    const text = JSON.stringify(await walk());
    expect(text).not.toContain("CANARY-LS-tool-input");
    expect(text).not.toContain("CANARY-LS-tool-output");
    expect(text).not.toContain("CANARY-LS-synthetic");
  });

  it("gives a subagent a session of its own, with its brief and its result", async () => {
    const child = find(await walk(), SESSION, true);
    expect(child).toMatchObject({ via: "cli", project: "~/site", agent: threadHash(AGENT) });
    expect(child.messages.map(told)).toEqual([
      [{ by: "agent", kind: "brief" }, "CANARY-LS-brief"],
      [{ by: "harness", reason: "tool-result" }, ""],
    ]);
    expect(child.reply?.text).toBe("CANARY-LS-result There are 12 pages under docs.");
  });

  it("knows a child by its path when its lines do not say so", () => {
    const sub = NodePath.join(PROJECT, SESSION, "subagents", `agent-${AGENT}.jsonl`);
    expect(claudeMessages.fromPath!(sub)).toEqual({
      child: true,
      thread: threadHash(SESSION),
      agent: threadHash(AGENT),
    });
    expect(claudeMessages.fromPath!(NodePath.join(PROJECT, `${SESSION}.jsonl`))).toEqual({
      child: false,
      thread: threadHash(SESSION),
    });
    // Its first message reads like any prompt, and `isSidechain` alone makes it a brief.
    const [line] = claudeMessages.parse(
      JSON.stringify({
        type: "user",
        isSidechain: true,
        agentId: AGENT,
        sessionId: SESSION,
        entrypoint: "cli",
        timestamp: "2026-01-10T10:00:00.000Z",
        message: { role: "user", content: "please fix the build" },
      }),
      claudeMessages.initial(),
      PLACE,
    );
    expect(line).toMatchObject({ child: true, message: { by: "agent", kind: "brief" } });
  });

  it("puts a line with no time in no window", () => {
    const line = {
      type: "user",
      sessionId: SESSION,
      entrypoint: "cli",
      message: { role: "user", content: "a prompt with no time" },
    };
    const parse = (record: object) =>
      claudeMessages.parse(JSON.stringify(record), claudeMessages.initial(), PLACE);
    expect(parse(line)).toEqual([]);
    expect(parse({ ...line, timestamp: "2026-01-10T10:00:00.000Z" })).toHaveLength(1);
  });

  it("tells a brief and a notification from a prompt in a session T3 Code drove", async () => {
    const driven = find(await walk(), DRIVEN, false);
    expect(driven.via).toBe("t3-code");
    expect(driven.messages.map(told)).toEqual([
      [{ by: "agent" }, "Act"],
      [{ by: "wake", kind: "pull" }, "Update"],
      [{ by: "user" }, "CANARY-LS-prompt"],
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
      .flatMap((session) => session.messages)
      // An image alone is the user's too, and usage counts no prompt with no text as written.
      .filter((message) => message.by === "user" && message.text !== "");
    expect(spoke).toBe(3);
    expect(written).toHaveLength(spoke);
  });

  it("hands the caller the text of a prompt", async () => {
    const prompts = (await walk())
      .flatMap((session) => session.messages)
      .filter((message) => message.by === "user")
      .map((message) => message.text);
    expect(prompts).toContain(`${CANARY}-prompt rename the helper in the sidebar`);
  });

  it("holds no text in its state", () => {
    const state = claudeMessages.initial();
    for (const path of FILES) {
      for (const line of NodeFS.readFileSync(path, "utf8").split("\n")) {
        if (line) claudeMessages.parse(line, state, PLACE);
      }
    }
    expect(state).toEqual({ via: "cli", folder: "~/site" });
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
    }
    expect(NodeFS.readFileSync(NodePath.join(dist, "messages.mjs"), "utf8")).toContain(
      "claudeMessages",
    );
  });
});
