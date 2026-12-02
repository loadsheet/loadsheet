import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { CANARY } from "@loadsheet/fixtures";
import type { Fact, Place } from "@loadsheet/kit";
import { threadHash } from "@loadsheet/kit";
import { readMessages, type Message, type SessionMessages } from "@loadsheet/kit/messages";
import { readTranscript } from "@loadsheet/kit/node";
import { describe, expect, it } from "vite-plus/test";
import { pi, piTranscripts } from "../src/index.ts";
import { piMessages } from "../src/messages.ts";

// Invented sessions, written by hand in the shape Pi's session format gives: a main session with
// one line of each kind, a `/fork` of it that copies its first turn behind a new header, and a
// version 1 session whose entries have no ids. No line comes from a real session.
const HOME = NodePath.join(import.meta.dirname, "fixtures/messages/pi");
const DIR = NodePath.join(HOME, "sessions/--home-user-site--");
const MAIN = "00000000-0000-4000-8000-00000000000a";
const FORK = "00000000-0000-4000-8000-00000000000b";
const LEGACY = "00000000-0000-4000-8000-00000000000c";
const session = (time: string, id: string) =>
  NodePath.join(DIR, `2026-02-10T${time}-000Z_${id}.jsonl`);
const FILES = [session("10-00-00", MAIN), session("12-00-00", FORK), session("13-00-00", LEGACY)];
const PLACE: Place = { home: "/home/user", env: { PI_CODING_AGENT_DIR: HOME } };
const at = (time: string) => `2026-02-10T${time}.000Z`;
const SINCE = Date.parse(at("00:00:00"));
const UNTIL = Date.parse("2026-02-11T00:00:00.000Z");

const walk = async (since = SINCE, until = UNTIL) => {
  const sessions: SessionMessages[] = [];
  for await (const read of readMessages({ place: PLACE, formats: [piMessages], since, until })) {
    sessions.push(read);
  }
  return sessions;
};
/** Who wrote a message, and how its text starts. */
const told = (message: Message) => {
  const { id: _id, at: _at, ...rest } = message;
  if (rest.by === "harness") return [rest] as const;
  const { text, ...by } = rest;
  return [by, text.split(" ")[0]] as const;
};
const of = (sessions: readonly SessionMessages[], thread: string) =>
  sessions.find((read) => read.thread === threadHash(thread))!;
const ids = (sessions: readonly SessionMessages[]) =>
  sessions.flatMap((read) => [
    ...read.messages.map((message) => message.id),
    ...(read.lastReply === undefined ? [] : [read.lastReply.id]),
  ]);
/** Parses one line after another of the same file, as the walk does. */
const reader = (path = FILES[0]!, file: string | undefined = "file") => {
  const state = piMessages.initial();
  const context = { place: PLACE, source: piMessages.fromPath!(path), file };
  let lineIndex = 0;
  const parse = (line: string) =>
    piMessages.parse(line, state, { ...context, lineIndex: lineIndex++ });
  return Object.assign((record: object) => parse(JSON.stringify(record)), { parse, state });
};
const header = (more: Record<string, unknown> = {}) => ({
  type: "session",
  version: 3,
  id: MAIN,
  timestamp: at("09:00:00"),
  cwd: "/home/user/site",
  ...more,
});
const user = (time: string, content: unknown, id: string | null = `u${time}`) => ({
  type: "message",
  ...(id === null ? {} : { id, parentId: null }),
  timestamp: at(time),
  message: { role: "user", content },
});
const USER = { by: "user", kind: "prompt" } as const;
const COMMAND = { by: "user", kind: "command" } as const;
const HARNESS_KEYS = ["at", "by", "id", "reason"];
const harness = (reason: string) => [{ by: "harness", reason }] as const;

describe("piMessages", () => {
  it("hands the caller the text of a plain prompt", async () => {
    const read = of(await walk(), MAIN);
    expect(read).toMatchObject({ harness: "pi", via: "cli", project: "~/site", child: false });
    expect(read.agent).toBeUndefined();
    expect(read.messages[0]).toEqual({
      ...USER,
      id: threadHash(`${threadHash(MAIN)}|a0000003`),
      at: Date.parse(at("10:00:02")),
      text: `${CANARY}-prompt rename the footer links`,
    });
  });

  it("says who wrote each line of a session", async () => {
    const read = of(await walk(), MAIN);
    expect(read.messages.map(told)).toEqual([
      [USER, "CANARY-LS-prompt"],
      // Text blocks joined, the image between them left out; then an image alone.
      [USER, "CANARY-LS-second"],
      [USER, ""],
      harness("empty"),
      [COMMAND, "!ls"],
      [COMMAND, "!!git"],
      [COMMAND, "/skill:review"],
      [COMMAND, "/skill:tidy"],
      harness("meta"),
      harness("meta"),
      harness("compaction"),
      harness("other"),
      [{ by: "wake", kind: "task" }, "<task-notification>CANARY-LS-notified"],
      [{ by: "wake", kind: "agent" }, "[T3"],
      [{ by: "agent", kind: "prompt" }, "Delegated"],
      // A brief's opening is the user's own text where nothing says T3 Code drove the session.
      [USER, "Act"],
    ]);
    const texts = read.messages.map((message) =>
      message.by === "harness" ? undefined : message.text,
    );
    expect(texts).toContain(`${CANARY}-second make them teal\nand bold`);
    expect(texts).toContain(`!ls ${CANARY}-shell`);
    expect(texts).toContain(`/skill:review ${CANARY}-args the footer`);
  });

  it("hands out a reason and no text for a line Pi wrote", async () => {
    const written = (await walk())
      .flatMap((read) => read.messages)
      .filter((message) => message.by === "harness");
    expect(written.map((message) => message.reason).sort()).toEqual(
      ["compaction", "empty", "meta", "meta", "other", "other"].sort(),
    );
    for (const message of written) expect(Object.keys(message).sort()).toEqual(HARNESS_KEYS);
  });

  it("reads no system prompt, thinking, tool, skill body, summary, title or extension text", async () => {
    const all = JSON.stringify(await walk());
    for (const kept of [
      "system",
      "thinking",
      "tool-input",
      "tool-output",
      "output",
      "skill-body",
      "extension",
      "custom",
      "state",
      "title",
      "summary",
      "branch",
    ]) {
      expect(all, kept).not.toContain(`${CANARY}-${kept}`);
    }
    // A fork's copy of the prompt is not a second one.
    expect(all.split(`${CANARY}-prompt`)).toHaveLength(2);
  });

  it("keeps the agent's last text as the session's last reply", async () => {
    // The last assistant line holds a tool call alone, and is no reply.
    const reply = of(await walk(), MAIN).lastReply;
    expect(reply).toMatchObject({
      at: Date.parse(at("10:24:00")),
      text: `${CANARY}-reply the footer links are renamed`,
    });
  });

  it("does not repeat a parent's prompts in a forked session", async () => {
    const fork = of(await walk(), FORK);
    expect(fork).toMatchObject({ child: false, thread: threadHash(FORK), project: "~/site" });
    expect(fork.messages.map(told)).toEqual([harness("other"), [USER, "CANARY-LS-forked"]]);
    expect(fork.lastReply?.text).toBe(`${CANARY}-fork-reply the links are teal`);
    // The copy keeps its parent's times: a window before the fork began holds it alone.
    const copy = of(await walk(SINCE, Date.parse(at("12:00:00"))), FORK);
    expect(copy.messages.map(told)).toEqual([harness("other")]);
    expect(copy.lastReply).toBeUndefined();
  });

  it("gives the messages and the last reply inside a window that cuts a session", async () => {
    const early = of(await walk(SINCE, Date.parse(at("10:10:00"))), MAIN);
    expect(early.messages.map(told)).toEqual([[USER, "CANARY-LS-prompt"]]);
    expect(early.lastReply?.text).toBe(`${CANARY}-early the links are renamed`);
    // Until is out, since is in.
    const middle = of(await walk(Date.parse(at("10:10:00")), Date.parse(at("10:13:00"))), MAIN);
    expect(middle.messages.map(told)).toEqual([
      [USER, "CANARY-LS-second"],
      [USER, ""],
      harness("empty"),
    ]);
    expect(middle.lastReply).toBeUndefined();
    // A window after the session's last line holds no session at all.
    expect(await walk(Date.parse(at("14:00:00")))).toEqual([]);
  });

  it("gives every message and reply an id of its own, the same in every walk", async () => {
    const first = ids(await walk());
    expect(first).toHaveLength(23);
    expect(new Set(first).size).toBe(first.length);
    for (const id of first) expect(id).toMatch(/^[0-9a-f]{16}$/u);
    expect(ids(await walk())).toEqual(first);
    // A narrower window gives the same lines the same ids.
    const late = ids(await walk(Date.parse(at("10:15:00"))));
    expect(late.length).toBeLessThan(first.length);
    expect(late.length).toBeGreaterThan(5);
    expect(first).toEqual(expect.arrayContaining(late));
  });

  it("hashes the session's id with the entry's, so a copied line has another id than its source", () => {
    const line = user("09:00:05", "a prompt", "a0000003");
    const own = reader();
    own(header());
    const fork = reader(FILES[1]);
    fork(header({ id: FORK, timestamp: at("09:30:00") }));
    expect(own(line)[0]!.message).toMatchObject({
      ...USER,
      id: threadHash(`${threadHash(MAIN)}|a0000003`),
    });
    expect(fork(line)[0]!.message).toEqual({
      by: "harness",
      reason: "other",
      id: threadHash(`${threadHash(FORK)}|a0000003`),
      at: Date.parse(at("09:00:05")),
    });
  });

  it("gives a line with no id of its own an id from its file and its place in it", async () => {
    const legacy = of(await walk(), LEGACY);
    expect(legacy.messages.map(told)).toEqual([
      [USER, "CANARY-LS-legacy"],
      [USER, "CANARY-LS-legacy"],
    ]);
    const [one, two] = legacy.messages;
    expect(one!.at).toBe(two!.at);
    expect(one!.id).not.toBe(two!.id);
    expect(legacy.lastReply!.id).not.toBe(two!.id);
    expect(of(await walk(), LEGACY)).toEqual(legacy);

    const line = user("09:00:05", "a prompt", null);
    const id = (file: string) => {
      const read = reader(FILES[0], file);
      read(header());
      return read(line)[0]!.message!.id;
    };
    expect(id("one")).toBe(threadHash(`one|${threadHash(MAIN)}|${at("09:00:05")}|message|1`));
    // Two files of one thread cannot give two such lines the same id.
    expect(id("two")).not.toBe(id("one"));
  });

  it("reads a session's start, thread and project as the usage reader does", async () => {
    const sessions = await walk();
    for (const path of FILES) {
      const read = await readTranscript(path, piTranscripts, undefined, { place: PLACE });
      const facts: Fact[] = [...read!.records, ...read!.tail];
      const started = facts.find((fact) => fact.type === "usage-session")!;
      const tokens = facts.find((fact) => fact.type === "usage-tokens")!;
      const mine = sessions.find((one) => one.thread === tokens.threadId)!;
      expect(mine, path).toMatchObject({ via: started.via, project: started.project });
      expect(piMessages.fromPath!(path).thread).toBe(tokens.threadId);
      // Usage opens a turn at each user message it does not skip as a copy; so does the walk.
      const turns = facts.filter((fact) => fact.type === "usage-turn" && fact.turns).length;
      const own = (await walk(Date.parse(`${started.day}T00:00:00.000Z`)))
        .find((one) => one.thread === tokens.threadId)!
        .messages.filter(
          (message) =>
            !(message.by === "harness" && message.reason !== "empty") &&
            !(message.by === "user" && message.kind === "command" && message.text.startsWith("!")),
        );
      if (path === FILES[1]) expect(turns).toBe(1);
      expect(own, path).toHaveLength(turns);
    }
    expect(piMessages.roots(PLACE)).toEqual(pi.machine!.roots!(PLACE));
  });

  it("names a file by the session id in its path, and reads the header once", () => {
    expect(piMessages.fromPath!(FILES[0]!)).toEqual({ child: false, thread: threadHash(MAIN) });
    expect(piMessages.fromPath!("/x/notes.jsonl")).toEqual({ child: false });
    expect(piMessages.roots(PLACE)).toEqual([`${HOME}/sessions`]);
    const read = reader();
    expect(read(header())).toEqual([]);
    // A second header is not the file's.
    read(header({ id: FORK, cwd: "/home/user/other", timestamp: at("09:30:00") }));
    expect(read(user("09:10:00", "a prompt"))[0]).toMatchObject({
      via: "cli",
      project: "~/site",
      child: false,
      thread: threadHash(MAIN),
      message: USER,
    });
  });

  it("calls a line no rule recognises the user's, before any header too", () => {
    const read = reader();
    expect(read(user("09:00:05", "a prompt with no session"))[0]).toMatchObject({
      via: "cli",
      project: "unknown",
      child: false,
      thread: threadHash(MAIN),
      message: { ...USER, text: "a prompt with no session" },
    });
  });

  it("puts a line with no time in no window, and skips what is not JSON", () => {
    const read = reader();
    read(header());
    const { timestamp: _timestamp, ...undated } = user("09:00:05", "a prompt");
    expect(read(undated)).toEqual([]);
    expect(read.parse('{"type":"message","message":')).toEqual([]);
    expect(read({ ...user("09:00:06", "a prompt"), message: "not a record" })).toEqual([]);
  });

  it("holds no text in its state", () => {
    for (const path of FILES) {
      const state = piMessages.initial();
      const context = { place: PLACE, source: piMessages.fromPath!(path), file: "file" };
      for (const [lineIndex, line] of NodeFS.readFileSync(path, "utf8").split("\n").entries()) {
        if (line) piMessages.parse(line, state, { ...context, lineIndex });
        expect(JSON.stringify(state)).not.toContain(CANARY);
      }
      if (path === FILES[0]) {
        expect(state).toEqual({
          started: true,
          project: "~/site",
          thread: threadHash(MAIN),
          since: Date.parse(at("10:00:00")),
        });
      }
    }
  });
});
