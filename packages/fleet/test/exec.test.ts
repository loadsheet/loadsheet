import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { expect, it, vi } from "vite-plus/test";
import { exec } from "../src/io/exec.ts";

vi.mock("node:child_process", { spy: true });
vi.mock("node:fs", { spy: true });

it.skipIf(process.platform !== "linux")(
  "does not enumerate helpers when procfs reports PIDs from an ancestor namespace",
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
      expect(spawnSync).not.toHaveBeenCalled();
      expect(readdirSync).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining("PID namespace"));
    } finally {
      vi.restoreAllMocks();
    }
  },
);
