import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import type { MessageFormat, MessageLine, Place, SessionMessages } from "../src/index.ts";
import { readMessages } from "../src/node/index.ts";

let root: string;
let sessions: string;
let place: Place;
/** A minute ago, so a file written now is newer than any window that starts here. */
let t0: number;

beforeEach(async () => {
  root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "loadsheet-messages-"));
  sessions = NodePath.join(root, "sessions");
  await NodeFSP.mkdir(NodePath.join(sessions, "subagents"), { recursive: true });
  place = { home: root, env: { XDG_CACHE_HOME: NodePath.join(root, "cache") } };
  t0 = Date.now() - 60_000;
});
afterEach(() => NodeFSP.rm(root, { recursive: true, force: true }));

type Row = { n: number; by?: "user" | "reply"; thread?: string };
const row = ({ n, by = "user", thread = "one" }: Row) =>
  JSON.stringify({ k: "msg", at: t0 + n, by, thread, text: `text ${n}` });

/** One message or reply a line, `at` in epoch ms; `onLine` runs as each line is parsed. */
const format = (onLine?: (n: number) => void): MessageFormat<{ lines: number }> => ({
  harness: "invented",
  roots: () => [sessions],
  fromPath: (path) => ({ child: path.includes(`${NodePath.sep}subagents${NodePath.sep}`) }),
  markers: ['"k":"msg"'],
  initial: () => ({ lines: 0 }),
  parse(line, state): MessageLine[] {
    let value: { at: number; by: string; thread: string; text: string };
    try {
      value = JSON.parse(line);
    } catch {
      return [];
    }
    state.lines += 1;
    onLine?.(state.lines);
    const where = { via: "cli", project: "~/site", child: false, thread: value.thread };
    const said = { at: value.at, text: value.text };
    return [
      value.by === "reply"
        ? { ...where, reply: said }
        : { ...where, message: { by: "user", ...said } },
    ];
  },
});

const walk = async (options: {
  since: number;
  until?: number;
  format?: MessageFormat<{ lines: number }>;
}) => {
  const found: SessionMessages[] = [];
  for await (const session of readMessages({
    place,
    formats: [options.format ?? format()],
    since: options.since,
    ...(options.until === undefined ? {} : { until: options.until }),
  })) {
    found.push(session);
  }
  return found;
};
const texts = (found: readonly SessionMessages[]) =>
  found.flatMap((session) => session.messages.map((message) => message.text));
const file = (name = "a.jsonl") => NodePath.join(sessions, name);

describe("readMessages", () => {
  it("takes a message written at `since` and leaves one written at `until`", async () => {
    await NodeFSP.writeFile(file(), [1, 2, 3, 4].map((n) => `${row({ n })}\n`).join(""));
    expect(texts(await walk({ since: t0 + 2, until: t0 + 4 }))).toEqual(["text 2", "text 3"]);
  });

  it("ends the window when the walk starts, unless told", async () => {
    await NodeFSP.writeFile(file(), `${row({ n: 1 })}\n${row({ n: 3_600_000 })}\n`);
    expect(texts(await walk({ since: t0 }))).toEqual(["text 1"]);
  });

  it("gives each session its messages in order and the last reply in the window", async () => {
    await NodeFSP.writeFile(
      file(),
      [
        row({ n: 1 }),
        row({ n: 2, by: "reply" }),
        row({ n: 3, thread: "two" }),
        row({ n: 4 }),
        row({ n: 5, by: "reply" }),
        row({ n: 9, by: "reply" }),
      ]
        .map((line) => `${line}\n`)
        .join(""),
    );
    const found = await walk({ since: t0, until: t0 + 9 });
    expect(found).toMatchObject([
      { harness: "invented", via: "cli", project: "~/site", child: false, thread: "one" },
      { thread: "two" },
    ]);
    expect(texts([found[0]!])).toEqual(["text 1", "text 4"]);
    expect(found[0]!.reply).toEqual({ at: t0 + 5, text: "text 5" });
    expect(found[1]!.reply).toBeUndefined();
  });

  it("yields no session for a file with nothing in the window", async () => {
    await NodeFSP.writeFile(file(), `${row({ n: 1 })}\n`);
    expect(await walk({ since: t0 + 2, until: t0 + 3 })).toEqual([]);
  });

  it("takes a child from its path, and its prompt as its parent's brief", async () => {
    await NodeFSP.writeFile(file("subagents/agent-1.jsonl"), `${row({ n: 1 })}\n`);
    const [child] = await walk({ since: t0 });
    expect(child).toMatchObject({ child: true, thread: "one" });
    expect(child!.messages).toEqual([{ by: "agent", kind: "brief", at: t0 + 1, text: "text 1" }]);
  });

  it("loses and repeats nothing of a file that grows while it is read", async () => {
    const until = t0 + 10;
    await NodeFSP.writeFile(file(), [1, 2, 3].map((n) => `${row({ n })}\n`).join(""));
    // The harness writes two more lines while the walk is on the file's second.
    const growing = format((line) => {
      if (line === 2) NodeFS.appendFileSync(file(), `${row({ n: 10 })}\n${row({ n: 11 })}\n`);
    });
    const first = texts(await walk({ since: t0, until, format: growing }));
    const second = texts(await walk({ since: until, until: t0 + 20 }));
    expect(first).toEqual(["text 1", "text 2", "text 3"]);
    expect(second).toEqual(["text 10", "text 11"]);
  });

  it("skips a last line still being written, and takes it once it is whole", async () => {
    const whole = row({ n: 2 });
    await NodeFSP.writeFile(file(), `${row({ n: 1 })}\n${whole.slice(0, whole.length - 9)}`);
    expect(texts(await walk({ since: t0 }))).toEqual(["text 1"]);
    await NodeFSP.appendFile(file(), whole.slice(whole.length - 9));
    expect(texts(await walk({ since: t0 }))).toEqual(["text 1", "text 2"]);
    await NodeFSP.appendFile(file(), "\n");
    expect(texts(await walk({ since: t0 }))).toEqual(["text 1", "text 2"]);
  });

  it("writes no file", async () => {
    await NodeFSP.writeFile(file(), `${row({ n: 1 })}\n`);
    await NodeFSP.writeFile(file("subagents/agent-1.jsonl"), `${row({ n: 2 })}\n`);
    const tree = async () =>
      Promise.all(
        (await NodeFSP.readdir(root, { recursive: true })).sort().map(async (name) => {
          const stats = await NodeFSP.stat(NodePath.join(root, name));
          return [name, stats.size, stats.mtimeMs];
        }),
      );
    const before = await tree();
    expect(texts(await walk({ since: t0 }))).toHaveLength(2);
    expect(await tree()).toEqual(before);
    expect(NodeFS.existsSync(NodePath.join(root, "cache"))).toBe(false);
  });

  it("refuses a window that is not a time", async () => {
    await expect(walk({ since: Number.NaN })).rejects.toThrow(TypeError);
  });
});
