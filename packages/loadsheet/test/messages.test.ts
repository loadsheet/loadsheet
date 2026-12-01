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
import { CANARY, findCanary, findCanaryInDir } from "@loadsheet/fixtures";
import { claudeMessages } from "@loadsheet/harnesses/messages";
import type { SessionMessages } from "@loadsheet/kit";
import { readMessages } from "@loadsheet/kit/node";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

// The promise the message walk is held to: it hands a prompt's text to the program that calls it,
// and the same text reaches nothing the CLI prints or keeps. The home is the invented session of
// `packages/harnesses/test/fixtures/messages`, where every text carries the canary. Runs the built
// CLI, so `pnpm build` comes first.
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
      .filter((message) => message.by === "user")
      .map((message) => message.text);
    expect(prompts.some((text) => text.includes(CANARY))).toBe(true);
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
    // The scan read the sessions the walk reads, or the check above proves nothing.
    expect(json.stdout).toContain("claude-code");
    expect(scan.stdout).toContain("usage");
    expect(readdirSync(cache, { recursive: true }).length).toBeGreaterThan(0);
    expect(await findCanaryInDir(cache)).toEqual([]);
  });

  it("is written to no file by the walk", async () => {
    const before = tree(root);
    expect((await walk()).length).toBeGreaterThan(0);
    expect(tree(root)).toEqual(before);
  });
});

describe("the built CLI", () => {
  it("holds no message reader and no walk", () => {
    const files = readdirSync(dist, { recursive: true, encoding: "utf8" }).filter((name) =>
      /\.(?:mjs|js|html)$/u.test(name),
    );
    expect(files).toEqual(expect.arrayContaining(["cli.mjs", "scan-worker.mjs"]));
    for (const name of files) {
      const source = readFileSync(join(dist, name), "utf8");
      expect(source, name).not.toContain("harnesses/messages");
      expect(source, name).not.toContain("readMessages");
      expect(source, name).not.toContain("claudeMessages");
    }
  });
});
