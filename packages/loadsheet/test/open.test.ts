import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { openPage, shouldOpen } from "../src/page.ts";

const person = { reader: "terminal", format: "text", env: {} };

describe("shouldOpen", () => {
  it("opens for a person at a terminal", () => {
    expect(shouldOpen(person)).toBe(true);
  });

  it.each([
    ["an agent", { reader: "agent", format: "agent" }],
    ["CI", { reader: "ci", format: "text" }],
    ["a pipe", { reader: "pipe", format: "text" }],
    ["--json", { reader: "terminal", format: "json" }],
    ["--no-open", { noOpen: true }],
    ["ssh (SSH_CONNECTION)", { env: { SSH_CONNECTION: "1.2.3.4 22 5.6.7.8 22" } }],
    ["ssh (SSH_TTY)", { env: { SSH_TTY: "/dev/pts/0" } }],
  ])("does not open for %s", (_, change) => {
    expect(shouldOpen({ ...person, ...change })).toBe(false);
  });
});

describe("openPage", () => {
  const start = (error?: Error) => {
    const child = { on: vi.fn(), unref: vi.fn() };
    const spawn = vi.fn(() => child);
    return { child, spawn: spawn as never, calls: spawn.mock.calls, error };
  };

  it.each([
    ["linux", "xdg-open", ["/r/page.html"]],
    ["darwin", "open", ["/r/page.html"]],
    ["win32", "rundll32", ["url.dll,FileProtocolHandler", "/r/page.html"]],
  ] as const)("runs the %s opener without a shell", (platform, program, args) => {
    const { spawn, calls } = start();
    openPage("/r/page.html", platform, spawn);
    expect(calls).toEqual([[program, args, { stdio: "ignore", detached: true }]]);
  });

  it("swallows an opener that is missing", () => {
    const { child, spawn } = start();
    openPage("/r/page.html", "linux", spawn);
    const [event, onError] = child.on.mock.calls[0]!;
    expect(event).toBe("error");
    expect(() => onError(new Error("spawn xdg-open ENOENT"))).not.toThrow();
  });
});

// The built CLI with an opener on PATH that leaves a marker: a piped run is no person at a terminal.
describe("loadsheet does not open the report", () => {
  const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
  const fixtures = fileURLToPath(new URL("fixtures/", import.meta.url));
  const home = join(fixtures, "home");
  let root: string;
  let marker: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "loadsheet-open-"));
    marker = join(root, "opened");
    const bin = join(root, "bin");
    mkdirSync(bin);
    for (const name of ["xdg-open", "open"]) {
      writeFileSync(join(bin, name), `#!/bin/sh\necho "$@" >> "${marker}"\n`);
      chmodSync(join(bin, name), 0o755);
    }
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  it.each([[[]], [["--no-open"]], [["--json"]]])("with %j piped", (args) => {
    const result = spawnSync(process.execPath, [cli, ...args], {
      encoding: "utf8",
      cwd: home,
      env: {
        PATH: `${join(root, "bin")}${delimiter}${process.env.PATH ?? ""}`,
        HOME: home,
        XDG_CACHE_HOME: join(root, "cache"),
        LOADSHEET_WEB_DIR: join(fixtures, "web"),
      },
    });
    expect(result.status).toBe(0);
    expect(existsSync(marker)).toBe(false);
  });
});
