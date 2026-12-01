import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { EventEmitter, once } from "node:events";
import { readdirSync, readFileSync, readlinkSync } from "node:fs";
import { expect, it, vi } from "vite-plus/test";
import { exec } from "../src/io/exec.ts";

vi.mock("node:child_process", { spy: true });
vi.mock("node:fs", { spy: true });

it.skipIf(process.platform !== "linux").each([
  { initNamespace: "pid:[52]", local: true },
  { initNamespace: "pid:[51]", local: false },
  { initNamespace: undefined, local: false },
])(
  "checks namespace identity without NStgid (init namespace: $initNamespace)",
  async ({ initNamespace, local }) => {
    vi.mocked(readFileSync).mockReturnValue(`Pid:\t${process.pid}\n`);
    vi.mocked(readlinkSync).mockImplementation((path) => {
      if (path === "/proc/self/ns/pid") return "pid:[52]";
      if (path === "/proc/1/ns/pid" && initNamespace) return initNamespace;
      throw new Error("PID namespace link unavailable");
    });
    vi.mocked(spawnSync).mockReturnValue({
      pid: 0,
      output: [],
      stdout: "1 0\n",
      stderr: "",
      status: 0,
      signal: null,
    });
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    try {
      const controller = new AbortController();
      const running = exec(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        signal: controller.signal,
        keepTerminal: true,
      });
      controller.abort();
      await expect(running).rejects.toBe(controller.signal.reason);
      // Where /proc can't name this process's children, the command runs in its own group.
      expect(vi.mocked(spawn).mock.lastCall?.[2]).toMatchObject({ detached: !local });
      expect(spawnSync).toHaveBeenCalledTimes(local ? 1 : 0);
      expect(warn).not.toHaveBeenCalled();
    } finally {
      vi.resetAllMocks();
      warn.mockRestore();
    }
  },
);

it.skipIf(process.platform !== "linux")(
  "runs the command in its own group when procfs reports PIDs from an ancestor namespace",
  async () => {
    vi.mocked(readFileSync).mockReturnValue(`NStgid:\t${process.pid}\t${process.pid}\n`);
    vi.mocked(readdirSync).mockReturnValue([]);
    vi.mocked(spawnSync).mockReturnValue({
      pid: 0,
      output: [],
      stdout: "",
      stderr: "",
      status: 1,
      signal: null,
    });
    const warn = vi.spyOn(process, "emitWarning").mockImplementation(() => {});
    try {
      const controller = new AbortController();
      const running = exec(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        signal: controller.signal,
        keepTerminal: true,
      });
      controller.abort();
      await expect(running).rejects.toBe(controller.signal.reason);
      expect(vi.mocked(spawn).mock.lastCall?.[2]).toMatchObject({ detached: true });
      expect(spawnSync).not.toHaveBeenCalled();
      expect(readdirSync).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      vi.restoreAllMocks();
    }
  },
);

it.skipIf(process.platform === "win32")(
  "stops watching a command that keeps the terminal once it exits, while its output is still open",
  async () => {
    vi.mocked(readFileSync).mockReturnValue(`NStgid:\t${process.pid}\n`);
    try {
      // The helper outlives the command and holds its output, so `close` comes long after `exit`.
      const helper = "setTimeout(() => {}, 1500)";
      const command = `require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(helper)}], { stdio: "inherit" }).unref()`;
      const before = new Set(process.listeners("SIGTERM"));
      const running = exec(process.execPath, ["-e", command], { keepTerminal: true });
      const child = vi.mocked(spawn).mock.results.at(-1)?.value as ChildProcess;
      const forward = process.listeners("SIGTERM").find((listener) => !before.has(listener));
      expect(forward).toBeDefined();
      let closed = false;
      child.once("close", () => (closed = true));

      await once(child, "exit");
      // Its PID may name another process now, so a signal to this program must not reach it.
      expect(closed).toBe(false);
      expect(process.listeners("SIGTERM")).not.toContain(forward);
      expect((await running).code).toBe(0);
      expect(spawnSync).not.toHaveBeenCalled();
    } finally {
      vi.resetAllMocks();
    }
  },
);

it.skipIf(process.platform === "win32")(
  "keeps watching a command whose group got the PID of an exited command that keeps the terminal",
  async () => {
    vi.mocked(readFileSync).mockReturnValue(`NStgid:\t${process.pid}\n`);
    const fake = () =>
      Object.assign(new EventEmitter(), { pid: 424242, exitCode: null, kill: () => true });
    try {
      const before = new Set(process.listeners("SIGTERM"));
      const first = fake();
      vi.mocked(spawn).mockReturnValueOnce(first as unknown as ChildProcess);
      const foreground = exec("first", [], { keepTerminal: true });
      first.emit("exit", 0);

      // The second command gets the same PID while the first one's output is still open.
      const second = fake();
      vi.mocked(spawn).mockReturnValueOnce(second as unknown as ChildProcess);
      const grouped = exec("second", [], { shell: true });
      const forward = process.listeners("SIGTERM").find((listener) => !before.has(listener));
      expect(forward).toBeDefined();

      first.emit("close", 0);
      expect((await foreground).code).toBe(0);
      expect(process.listeners("SIGTERM")).toContain(forward);

      second.emit("close", 0);
      expect((await grouped).code).toBe(0);
      expect(process.listeners("SIGTERM")).not.toContain(forward);
    } finally {
      vi.resetAllMocks();
    }
  },
);
