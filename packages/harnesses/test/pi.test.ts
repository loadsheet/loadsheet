import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { findCanary } from "@loadsheet/fixtures";
import { activeGap, threadHash, type Fact, type Place } from "@loadsheet/kit";
import { readTranscript, scanMachine, type ReadPosition } from "@loadsheet/kit/node";
import { parseScan } from "@loadsheet/schema";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { pi, piSessionId, piTranscripts } from "../src/index.ts";

// `session.jsonl` and `fork.jsonl` are invented in the shape Pi's session format (version 3) gives:
// a session with tool calls, a title, a cache warm-up, a model change, a stopped answer and a
// compaction, and a `/fork` of it that copies its first turn behind a new header.
const FIXTURES = NodePath.join(import.meta.dirname, "fixtures", "pi");
const place: Place = { home: "/home/u", env: {} };
const FIRST = "00000000-0000-4000-8000-000000000001";
const FORK = "00000000-0000-4000-8000-000000000002";
const FORBIDDEN = ["invented", "00000000-0000", "/home/u", "a0000", "call-1"];

const ofType = <T extends Fact["type"]>(facts: readonly Fact[], type: T) =>
  facts.filter((fact): fact is Extract<Fact, { type: T }> => fact.type === type);

const fixture = (name: string) => NodeFSP.readFile(NodePath.join(FIXTURES, name), "utf8");
const linesOf = async (name: string) => (await fixture(name)).split("\n").filter(Boolean);

/** Runs lines through the format the way readTranscript does, markers and place included. */
const parseAll = (lines: readonly string[]) => {
  const state = piTranscripts.initial();
  const facts: Fact[] = [];
  for (const line of lines) {
    if (!piTranscripts.markers.some((marker) => line.includes(marker))) continue;
    facts.push(...piTranscripts.parse(line, state, place));
  }
  return { facts, state };
};

const seconds = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const base = { via: "cli", project: "~/play", thread: "main" } as const;
const tokens = (
  day: string,
  model: string,
  counts: { input: number; output: number; cacheRead?: number; cacheWrite?: number },
  more: Record<string, number | string>,
) => ({
  type: "usage-tokens",
  day,
  ...base,
  model,
  reasoning: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWrite5m: 0,
  cacheWrite1h: 0,
  cacheRewrite: 0,
  ...counts,
  ...more,
});

describe("Pi sessions", () => {
  it("counts each request's tokens and model, cache warm-ups and compactions too", async () => {
    const { facts } = parseAll(await linesOf("session.jsonl"));
    expect(ofType(facts, "session")).toEqual([{ type: "session", day: "2026-11-29", via: "cli" }]);
    expect(ofType(facts, "usage-session")).toEqual([
      { type: "usage-session", day: "2026-11-29", ...base },
    ]);
    const thread = threadHash(FIRST);
    const prompt = seconds("2026-11-29T10:00:01.000Z");
    const at = (iso: string) => ({ threadId: thread, at: seconds(iso) });
    expect(ofType(facts, "usage-tokens")).toEqual([
      tokens(
        "2026-11-29",
        "claude-sonnet-4-5",
        { input: 1200, output: 300, cacheRead: 8000, cacheWrite: 2000 },
        {
          reasoning: 100,
          cacheWrite1h: 500,
          activeSeconds: 0,
          since: prompt,
          ...at("2026-11-29T10:00:05.000Z"),
        },
      ),
      tokens(
        "2026-11-29",
        "claude-sonnet-4-5",
        { input: 100, output: 50, cacheRead: 11_000 },
        { activeSeconds: 5, since: prompt, ...at("2026-11-29T10:00:10.000Z") },
      ),
      // A `usage` entry names its own model.
      tokens(
        "2026-11-29",
        "claude-sonnet-4-5",
        { input: 0, output: 0, cacheRead: 50_000 },
        {
          activeSeconds: activeGap(
            Date.parse("2026-11-29T10:00:10.000Z"),
            Date.parse("2026-11-29T10:30:00.000Z"),
          ),
          since: prompt,
          ...at("2026-11-29T10:30:00.000Z"),
        },
      ),
      tokens(
        "2026-11-29",
        "gpt-5.1",
        { input: 10, output: 2 },
        {
          activeSeconds: activeGap(
            Date.parse("2026-11-29T10:30:00.000Z"),
            Date.parse("2026-11-29T11:00:04.000Z"),
          ),
          since: seconds("2026-11-29T11:00:00.000Z"),
          ...at("2026-11-29T11:00:04.000Z"),
        },
      ),
      // The compaction's summary names no model.
      tokens(
        "2026-11-29",
        "unknown",
        { input: 3000, output: 500 },
        {
          activeSeconds: activeGap(
            Date.parse("2026-11-29T11:00:04.000Z"),
            Date.parse("2026-11-29T11:05:00.000Z"),
          ),
          since: seconds("2026-11-29T11:00:00.000Z"),
          ...at("2026-11-29T11:05:00.000Z"),
        },
      ),
    ]);
    // The first request's whole input: uncached, read and written.
    expect(ofType(facts, "tokens")).toEqual([
      { type: "tokens", day: "2026-11-29", via: "cli", tokens: 11_200 },
    ]);
    expect(ofType(facts, "compaction")).toEqual([
      {
        type: "compaction",
        day: "2026-11-29",
        ...base,
        threadId: thread,
        manual: false,
        first: true,
      },
    ]);
    expect(ofType(facts, "usage-title")).toEqual([
      { type: "usage-title", threadId: thread, title: "Fix the login form" },
    ]);
  });

  it("counts a request before midnight and times the turn through completion", () => {
    const started = "2026-11-29T23:59:58.000Z";
    const completed = "2026-11-30T00:00:02.000Z";
    const { facts, state } = parseAll(
      [
        { type: "session", timestamp: started, id: FIRST, cwd: "/home/u/play" },
        { type: "message", timestamp: started, message: { role: "user" } },
        {
          type: "message",
          timestamp: completed,
          message: {
            role: "assistant",
            timestamp: Date.parse(started) + 1000,
            usage: { input: 1 },
          },
        },
      ].map((line) => JSON.stringify(line)),
    );
    expect(ofType(facts, "usage-tokens")).toMatchObject([
      { day: "2026-11-29", at: seconds(started) + 1 },
    ]);
    expect(ofType(facts, "usage-hour")).toContainEqual({
      type: "usage-hour",
      day: "2026-11-29",
      hour: 23,
      thread: "main",
      requests: 1,
    });
    expect(piTranscripts.provisional?.(state)).toEqual([
      { type: "usage-turn", day: "2026-11-29", ...base, timed: 1, durationMs: 4000 },
    ]);
  });

  it("times turns from a prompt to its last answer, a stopped one interrupted", async () => {
    const { facts, state } = parseAll(await linesOf("session.jsonl"));
    const turn = { type: "usage-turn", day: "2026-11-29", ...base } as const;
    expect(ofType(facts, "usage-turn")).toEqual([
      { ...turn, turns: 1 },
      { ...turn, toolCalls: 1 },
      { ...turn, toolCalls: 1 },
      { ...turn, timed: 1, durationMs: 9000 },
      { ...turn, turns: 1 },
      { ...turn, interrupted: 1, timed: 1, durationMs: 4000 },
      { ...turn, turns: 1 },
    ]);
    expect(ofType(facts, "usage-spoke")).toEqual([
      { type: "usage-spoke", day: "2026-11-29", ...base },
    ]);
    // The built-in `read` keeps its name; an extension's tool does not.
    expect(ofType(facts, "usage-tool").map(({ tool }) => tool)).toEqual(["read", "other"]);
    const hours = ofType(facts, "usage-hour");
    expect(hours.filter((hour) => hour.turns).map(({ hour }) => hour)).toEqual([10, 11, 11]);
    expect(hours.filter((hour) => hour.requests).map(({ hour }) => hour)).toEqual([
      10, 10, 10, 11, 11,
    ]);
    // The last prompt has no answer yet, so the end of the file closes nothing.
    expect(piTranscripts.provisional!(state)).toEqual([]);
    const answered = parseAll((await linesOf("session.jsonl")).slice(0, 7));
    expect(piTranscripts.provisional!(answered.state)).toEqual([
      { ...turn, timed: 1, durationMs: 9000 },
    ]);
  });

  it("skips what a fork copied from the session it started from", async () => {
    const { facts } = parseAll(await linesOf("fork.jsonl"));
    expect(ofType(facts, "usage-session")).toEqual([
      { type: "usage-session", day: "2026-11-30", ...base },
    ]);
    expect(ofType(facts, "usage-tokens")).toEqual([
      tokens(
        "2026-11-30",
        "claude-sonnet-4-5",
        { input: 40, output: 7 },
        {
          activeSeconds: 0,
          threadId: threadHash(FORK),
          since: seconds("2026-11-30T09:01:00.000Z"),
          at: seconds("2026-11-30T09:01:03.000Z"),
        },
      ),
    ]);
    expect(ofType(facts, "usage-tool")).toEqual([]);
    expect(ofType(facts, "usage-turn").filter((fact) => fact.turns)).toHaveLength(1);
  });

  it("keeps ids, the home folder and every text out of the Facts and the State", async () => {
    for (const name of ["session.jsonl", "fork.jsonl"]) {
      const { facts, state } = parseAll(await linesOf(name));
      expect(findCanary({ facts, state }, FORBIDDEN)).toEqual([]);
    }
  });

  it("names a session file by the id after its timestamp", () => {
    expect(piSessionId(`/s/--home-u--/2026-11-29T10-00-00-000Z_${FIRST}.jsonl`)).toBe(FIRST);
    expect(piSessionId(`C:\\s\\--C--u--\\2026-11-29T10-00-00-000Z_my-id.jsonl`)).toBe("my-id");
    expect(piSessionId("/s/--home-u--/notes.jsonl")).toBeUndefined();
  });

  describe("on disk", () => {
    let home: string;
    beforeEach(async () => {
      home = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "loadsheet-pi-"));
    });
    afterEach(async () => {
      await NodeFSP.rm(home, { recursive: true, force: true });
    });

    it("gives the same Facts and State when it resumes after any line", async () => {
      const lines = (await linesOf("session.jsonl")).map((line) => `${line}\n`);
      const path = NodePath.join(home, `2026-11-29T10-00-00-000Z_${FIRST}.jsonl`);
      await NodeFSP.writeFile(path, lines.join(""));
      const whole = await readTranscript(path, piTranscripts, undefined, { place });
      expect(ofType(whole!.records, "usage-tokens")).toHaveLength(5);
      for (let split = 1; split < lines.length; split++) {
        await NodeFSP.writeFile(path, lines.slice(0, split).join(""));
        const first = await readTranscript(path, piTranscripts, undefined, { place });
        await NodeFSP.appendFile(path, lines.slice(split).join(""));
        const saved = JSON.parse(JSON.stringify(first!.position)) as ReadPosition;
        const second = await readTranscript(path, piTranscripts, saved, { place });
        expect(second!.resumed, `split ${split}`).toBe(true);
        expect([...first!.records, ...second!.records], `split ${split}`).toEqual(whole!.records);
      }
    });

    const writeSessions = async (dir: string) => {
      const folder = NodePath.join(
        dir,
        `--${home.replace(/^\//u, "").replace(/[/\\:]/gu, "-")}-play--`,
      );
      await NodeFSP.mkdir(folder, { recursive: true });
      for (const [name, id, started] of [
        ["session.jsonl", FIRST, "2026-11-29T10-00-00-000Z"],
        ["fork.jsonl", FORK, "2026-11-30T09-00-00-000Z"],
      ] as const) {
        const text = (await fixture(name)).replaceAll("/home/u", home);
        await NodeFSP.writeFile(NodePath.join(folder, `${started}_${id}.jsonl`), text);
      }
    };

    const scanOf = async (env: Record<string, string> = {}, cwd = home) =>
      parseScan(
        await scanMachine({
          harnesses: [pi],
          place: { home, env, cwd },
          cacheDir: NodePath.join(home, "cache"),
          days: 2,
          tool: "loadsheet@test",
          now: new Date("2026-11-30T23:00:00.000Z"),
        }),
      );

    it("scans both sessions from Pi's folder, each request once", async () => {
      await writeSessions(NodePath.join(home, ".pi", "agent", "sessions"));
      const scan = await scanOf();
      const row = (day: string) =>
        expect.objectContaining({ harness: "pi", via: "cli", day, project: "~/play", sessions: 1 });
      expect(scan.usage?.sessions).toEqual(
        expect.arrayContaining([row("2026-11-29"), row("2026-11-30")]),
      );
      expect(scan.usage?.sessions).toHaveLength(2);
      const cell = (day: string, model: string, counts: Record<string, number>) =>
        expect.objectContaining({ harness: "pi", via: "cli", day, model, ...counts });
      expect(scan.usage?.tokens).toEqual(
        expect.arrayContaining([
          cell("2026-11-29", "claude-sonnet-4-5", {
            requests: 3,
            input: 1300,
            output: 350,
            cacheRead: 69_000,
            cacheWrite: 2000,
          }),
          cell("2026-11-29", "gpt-5.1", { requests: 1, input: 10, output: 2 }),
          cell("2026-11-29", "unknown", { requests: 1, input: 3000, output: 500 }),
          cell("2026-11-30", "claude-sonnet-4-5", { requests: 1, input: 40, output: 7 }),
        ]),
      );
      expect(scan.usage?.tokens).toHaveLength(4);
      expect(scan.usage?.titles).toContainEqual({
        harness: "pi",
        id: threadHash(FIRST),
        title: "Fix the login form",
      });
      expect(findCanary(scan, [...FORBIDDEN, home])).toEqual([]);
      for (const file of await NodeFSP.readdir(NodePath.join(home, "cache"))) {
        const text = await NodeFSP.readFile(NodePath.join(home, "cache", file), "utf8");
        for (const secret of [home, FIRST, "An invented prompt", "invented.md"]) {
          expect(text).not.toContain(secret);
        }
      }
    });

    it("reads the sessions from PI_CODING_AGENT_SESSION_DIR when it is set", async () => {
      await writeSessions(NodePath.join(home, "elsewhere"));
      const scan = await scanOf({ PI_CODING_AGENT_SESSION_DIR: "~/elsewhere" });
      expect(scan.usage?.sessions.reduce((sum, row) => sum + row.sessions, 0)).toBe(2);
    });

    it("resolves a relative PI_CODING_AGENT_SESSION_DIR from the working directory", async () => {
      const cwd = NodePath.join(home, "work");
      await writeSessions(NodePath.join(cwd, "elsewhere"));
      const scan = await scanOf({ PI_CODING_AGENT_SESSION_DIR: "elsewhere" }, cwd);
      expect(scan.usage?.sessions.reduce((sum, row) => sum + row.sessions, 0)).toBe(2);
    });
  });
});
