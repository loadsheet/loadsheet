import { spawn, spawnSync } from "node:child_process";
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
