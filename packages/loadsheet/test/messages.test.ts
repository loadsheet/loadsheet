import { spawnSync } from "node:child_process";
import {
  cpSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker } from "node:worker_threads";
import { CANARY, findCanary, findCanaryInDir } from "@loadsheet/fixtures";
import { harnesses } from "@loadsheet/harnesses";
import { claudeMessages } from "@loadsheet/harnesses/messages";
import { threadHash } from "@loadsheet/kit";
import { readMessages, type SessionMessages } from "@loadsheet/kit/messages";
import { scanMachine } from "@loadsheet/kit/node";
import type { Scan } from "@loadsheet/schema";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

// The promise the message walk is held to: it hands a prompt's text to the program that calls it,
// and the same text reaches nothing the CLI prints or keeps. The home is the invented session of
// `packages/harnesses/test/fixtures/messages`, where every text carries the canary. Runs the built
// CLI, so `pnpm build` comes first.
const SESSION = "5e55a000-0000-4000-8000-00000000000a";
const DRIVEN = "5e55b000-0000-4000-8000-00000000000b";
const QUEUED = "5e55c000-0000-4000-8000-00000000000c";
const AGENT = "a1b2c3d4e5f60718";
const worker = new URL("../dist/scan-worker.mjs", import.meta.url);
const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
const dist = fileURLToPath(new URL("../dist/", import.meta.url));
const stub = fileURLToPath(new URL("fixtures/web/", import.meta.url));
const fixture = fileURLToPath(
  new URL("../../harnesses/test/fixtures/messages/projects/", import.meta.url),
);

let root: string;
let home: string;
let cache: string;
let env: Record<string, string>;
const run = (...args: string[]) =>
  spawnSync(process.execPath, [cli, ...args], { encoding: "utf8", cwd: home, env });
const walk = async () => {
  const sessions: SessionMessages[] = [];
  for await (const session of readMessages({
    place: { home, env },
    formats: [claudeMessages],
    since: Date.now() - 3 * 86_400_000,
  })) {
    sessions.push(session);
  }
  return sessions;
};
/**
 * What a scan counted of this fixture and of no other home: the five prompts its user wrote, its
 * three threads and their requests, its three `Agent` calls, and the subagent it started. A scan
 * that never read the fixture has none of them, and then finding no canary in it proves nothing.
 */
const expectFixtureCounted = (scan: Scan) => {
  const usage = scan.usage!;
  const claude = <T extends { harness: string }>(rows: readonly T[] | undefined) =>
    (rows ?? []).filter((row) => row.harness === "claude-code");
  expect(claude(usage.turns).reduce((sum, row) => sum + (row.spoke ?? 0), 0)).toBe(5);
  expect(Object.fromEntries(claude(usage.threads).map((row) => [row.id, row.requests]))).toEqual({
    [threadHash(SESSION)]: 9,
    [threadHash(DRIVEN)]: 2,
    [threadHash(QUEUED)]: 3,
  });
  expect(claude(usage.agents)).toEqual([
    { harness: "claude-code", id: threadHash(SESSION), agent: threadHash(AGENT), type: "Explore" },
  ]);
  expect(
    claude(usage.tools)
      .filter((row) => row.tool === "Agent")
      .reduce((sum, row) => sum + row.calls, 0),
  ).toBe(3);
};
/** Every file under `dir`, with its size and when it was last written. */
const tree = (dir: string) =>
  readdirSync(dir, { recursive: true, encoding: "utf8" })
    .sort()
    .map((name) => {
      const stats = statSync(join(dir, name));
      return [name, stats.size, stats.mtimeMs];
    });

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "loadsheet-messages-"));
  home = join(root, "home");
  cache = join(root, "cache");
  env = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    XDG_CACHE_HOME: cache,
    XDG_CONFIG_HOME: join(root, "config"),
    LOADSHEET_WEB_DIR: stub,
  };
  const projects = join(home, ".claude", "projects");
  cpSync(fixture, projects, { recursive: true });
  // The fixture's day becomes yesterday, so a scan of the last days reads it.
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  for (const name of readdirSync(projects, { recursive: true, encoding: "utf8" })) {
    if (!name.endsWith(".jsonl")) continue;
    const path = join(projects, name);
    writeFileSync(path, readFileSync(path, "utf8").replaceAll("2026-01-10", yesterday));
  }
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("a message's text", () => {
  it("reaches the program that calls the walk", async () => {
    const prompts = (await walk())
      .flatMap((session) => session.messages)
      .flatMap((message) => (message.by === "user" ? [message.text] : []));
    expect(prompts).toContain(`${CANARY}-prompt rename the helper in the sidebar`);
  });

  it("reaches no output of the CLI and no cache file", async () => {
    const text = run();
    const json = run("--json");
    const scan = run("--scan");
    const usage = run("usage", "--json");
    for (const result of [text, json, scan, usage]) {
      expect(result.status, result.stderr).toBe(0);
      expect(result.stdout).not.toContain(CANARY);
      expect(result.stderr).not.toContain(CANARY);
    }
    for (const result of [json, scan, usage]) {
      expect(findCanary(JSON.parse(result.stdout))).toEqual([]);
    }
    // The scan read the sessions the walk reads, or the checks above prove nothing.
    expectFixtureCounted(JSON.parse(scan.stdout) as Scan);
    expect(readdirSync(cache, { recursive: true }).length).toBeGreaterThan(0);
    expect(await findCanaryInDir(cache)).toEqual([]);
  });

  // The CLI reads a home this small on its own thread, so each way the scan reads is run here:
  // on this thread, and on the built worker the CLI starts for a large home.
  it.each(["this thread", "the scan worker"])(
    "reaches no Scan and no cache of a scan that reads on %s",
    async (where) => {
      const pooled = where === "the scan worker";
      const cacheDir = join(root, `cache-${pooled ? "worker" : "inline"}`);
      const posted = vi.spyOn(Worker.prototype, "postMessage");
      let scan: Scan;
      try {
        scan = await scanMachine({
          harnesses,
          days: 3,
          tool: "loadsheet@0.0.0-test",
          machine: "test-machine",
          place: { home, env },
          cacheDir,
          ...(pooled ? { worker, workers: 2, minPooledBytes: 0 } : {}),
        });
        // One job posted for each of the fixture's four transcripts, or none at all.
        expect(posted.mock.calls.length).toBe(pooled ? 4 : 0);
      } finally {
        posted.mockRestore();
      }
      expectFixtureCounted(scan);
      expect(findCanary(scan)).toEqual([]);
      expect(readdirSync(cacheDir, { recursive: true }).length).toBeGreaterThan(0);
      expect(await findCanaryInDir(cacheDir)).toEqual([]);
    },
  );

  it("is written to no file by the walk", async () => {
    const before = tree(root);
    expect((await walk()).length).toBeGreaterThan(0);
    expect(tree(root)).toEqual(before);
  });
});

describe("the built CLI", () => {
  // What this proves: no built file of the CLI names the walk or a message reader. It does not
  // prove the CLI cannot read a transcript: the scan reads every one, to count what is in it.
  it("names no message reader and no walk in any file it ships", () => {
    const files = readdirSync(dist, { recursive: true, encoding: "utf8" }).filter((name) =>
      /\.(?:mjs|js|html)$/u.test(name),
    );
    expect(files).toEqual(expect.arrayContaining(["cli.mjs", "scan-worker.mjs"]));
    for (const name of files) {
      const source = readFileSync(join(dist, name), "utf8");
      expect(source, name).not.toContain("harnesses/messages");
      expect(source, name).not.toContain("kit/messages");
      expect(source, name).not.toContain("readMessages");
      expect(source, name).not.toContain("claudeMessages");
    }
  });
});
