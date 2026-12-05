import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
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

describe("loadsheet browser launch", () => {
  const cli = fileURLToPath(new URL("../dist/cli.mjs", import.meta.url));
  const fixtures = fileURLToPath(new URL("fixtures/", import.meta.url));
  const home = join(fixtures, "home");
  let root: string;
  let marker: string;

  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), "loadsheet-open-"));
    marker = join(root, "opened");
  });
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const run = async (isTTY: boolean, args: string[]) => {
    rmSync(marker, { force: true });
    const cache = mkdtempSync(join(root, "cache-"));
    const preload = `
      import childProcess from "node:child_process";
      import { writeFileSync } from "node:fs";
      import { syncBuiltinESMExports } from "node:module";
      process.stdout.isTTY = ${isTTY};
      const { spawn } = childProcess;
      childProcess.spawn = (command, ...args) => {
        if (!["open", "xdg-open", "rundll32"].includes(command)) return spawn(command, ...args);
        writeFileSync(${JSON.stringify(marker)}, "opened");
        return { on() {}, unref() {} };
      };
      syncBuiltinESMExports();
    `;
    await promisify(execFile)(
      process.execPath,
      ["--import", `data:text/javascript,${encodeURIComponent(preload)}`, cli, ...args],
      {
        encoding: "utf8",
        cwd: home,
        env: {
          HOME: home,
          USERPROFILE: home,
          XDG_CACHE_HOME: cache,
          LOADSHEET_WEB_DIR: join(fixtures, "web"),
        },
      },
    );
    if (isTTY) {
      expect(readdirSync(join(cache, "loadsheet", "reports"))).toContainEqual(
        expect.stringMatching(/\.html$/u),
      );
    }
  };

  it.each([[[]], [["--no-open"]], [["--json"]]])("does not open with %j piped", async (args) => {
    await run(false, args);
    expect(existsSync(marker)).toBe(false);
  });

  it("opens by default at a terminal", async () => {
    await run(true, []);
    expect(existsSync(marker)).toBe(true);
  });

  it.each([[["--no-open"]], [["--json", "--format", "text"]]])(
    "does not open with %j at a terminal",
    async (args) => {
      await run(true, args);
      expect(existsSync(marker)).toBe(false);
    },
  );
});
