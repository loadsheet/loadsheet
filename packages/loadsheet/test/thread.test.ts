import { spawnSync } from "node:child_process";
import {
  closeSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { threadHash } from "@loadsheet/kit";
import { afterEach, beforeEach, expect, it } from "vite-plus/test";

const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const piSession = new URL("../../harnesses/test/fixtures/pi/session.jsonl", import.meta.url);
const day = "2026-11-29";
let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "loadsheet-thread-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const run = (command: string, ...args: string[]) => {
  const output = join(home, "stdout");
  const fd = openSync(output, "w");
  try {
    const result = spawnSync(
      process.execPath,
      [cli, "usage", command, ...args, "--since", day, "--until", day, "--json"],
      {
        cwd: home,
        encoding: "utf8",
        env: { HOME: home, XDG_CACHE_HOME: join(home, ".cache"), PATH: process.env.PATH ?? "" },
        stdio: ["ignore", fd, "pipe"],
      },
    );
    const stdout = readFileSync(output, "utf8");
    expect(result.status, stdout + result.stderr).toBe(0);
    return JSON.parse(stdout);
  } finally {
    closeSync(fd);
  }
};

it("finds a Codex rollout by its SQLite title and exposes that title by ID and in SQL", () => {
  const id = "00000000-0000-4000-8000-000000000003";
  const title = "Stored Codex title";
  const timestamp = `${day}T10:00:00.000Z`;
  const rollout = join(home, ".codex", "sessions", "2026", "11", "29", `rollout-${id}.jsonl`);
  mkdirSync(dirname(rollout), { recursive: true });
  writeFileSync(
    rollout,
    [
      { timestamp, type: "session_meta", payload: { id, timestamp, cwd: home, source: "cli" } },
      {
        timestamp,
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { total_token_usage: { input_tokens: 100, output_tokens: 10, total_tokens: 110 } },
        },
      },
    ]
      .map((entry) => `${JSON.stringify(entry)}\n`)
      .join(""),
  );
  const db = new DatabaseSync(join(home, ".codex", "state_5.sqlite"));
  db.exec("CREATE TABLE threads (id TEXT, name TEXT, updated_at_ms INTEGER, updated_at INTEGER)");
  db.prepare("INSERT INTO threads VALUES (?, ?, ?, NULL)").run(id, title, Date.parse(timestamp));
  db.close();

  const expected = { harness: "codex", id: threadHash(id), title };
  expect(run("thread", id, "--harness", "codex")).toMatchObject(expected);
  expect(run("thread", "stored codex", "--harness", "codex")).toMatchObject(expected);
  if (typeof DatabaseSync.prototype.setAuthorizer === "function") {
    expect(
      run("query", "--sql", "SELECT harness, id, title FROM titles", "--harness", "codex").rows,
    ).toEqual([[expected.harness, expected.id, expected.title]]);
  }
});

it("counts the Pi session's recorded tools, including when using the scan cache", () => {
  const folder = join(home, ".pi", "agent", "sessions", "--fixture--");
  mkdirSync(folder, { recursive: true });
  copyFileSync(
    piSession,
    join(folder, `${day}T10-00-00-000Z_00000000-0000-4000-8000-000000000001.jsonl`),
  );

  for (const match of ["Fix the login form", "00000000-0000-4000-8000-000000000001"]) {
    expect(run("thread", match, "--harness", "pi").tools).toEqual({
      total: 2,
      main: 2,
      subagent: 0,
      rows: [
        { tool: "other", main: 1, subagent: 0 },
        { tool: "read", main: 1, subagent: 0 },
      ],
    });
  }
});
