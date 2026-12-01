// A signal sent to the program's PID alone, as `kill <pid>` or a service manager sends it, never
// reaches a command that keeps the terminal: the terminal only signals the foreground group on
// Ctrl-C. The program has to stop that command and what it started itself.
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vite-plus/test";

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** The PIDs still running. An exited process nobody has reaped yet still answers `kill(pid, 0)`. */
const running = (pids: number[]) => {
  const ps = spawnSync("ps", ["-A", "-o", "pid=", "-o", "stat="], { encoding: "utf8" });
  expect(ps.status, ps.stderr).toBe(0);
  const states = new Map(
    ps.stdout
      .trim()
      .split("\n")
      .map((line) => line.trim().split(/\s+/) as [string, string])
      .map(([pid, state]) => [Number(pid), state]),
  );
  return pids.filter((pid) => states.has(pid) && !states.get(pid)!.startsWith("Z"));
};

it.skipIf(process.platform === "win32")(
  "stops a command that keeps the terminal, and its helper, when the program gets SIGTERM",
  async () => {
    // The command stands for git, and what it starts for git's transport helper.
    const helper = `setInterval(() => {}, 1000)`;
    const command = `
      const child = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(helper)}], { stdio: "ignore" });
      console.log(JSON.stringify([process.pid, child.pid]));
      setInterval(() => {}, 1000);`;
    const program = `
      import { exec } from "@loadsheet/fleet/io";
      const running = exec(process.execPath, ["-e", ${JSON.stringify(command)}], { keepTerminal: true });
      setInterval(() => {}, 1000);
      await running;`;
    const child = spawn(process.execPath, ["--input-type=module", "-e", program], {
      cwd: dirname(dirname(fileURLToPath(import.meta.url))),
      stdio: ["ignore", "ignore", "pipe"],
    });
    let pids: number[] = [];
    try {
      // exec collects the command's output, so its PIDs are read from the process table instead.
      const table = async () => {
        const ps = spawn("ps", ["-A", "-o", "pid=", "-o", "ppid="], {
          stdio: ["ignore", "pipe", "ignore"],
        });
        let out = "";
        ps.stdout.setEncoding("utf8").on("data", (chunk: string) => (out += chunk));
        await once(ps, "close");
        return out
          .trim()
          .split("\n")
          .map((line) => line.trim().split(/\s+/).map(Number) as [number, number]);
      };
      await expect
        .poll(
          async () => {
            const rows = await table();
            const command = rows.find(([, parent]) => parent === child.pid)?.[0];
            const helper = rows.find(([, parent]) => parent === command)?.[0];
            pids = command && helper ? [command, helper] : [];
            return pids.length;
          },
          { timeout: 10_000 },
        )
        .toBe(2);

      const closed = once(child, "close");
      process.kill(child.pid!, "SIGTERM");
      const [, signal] = await closed;
      expect(signal).toBe("SIGTERM");
      await expect.poll(() => running(pids), { timeout: 5000 }).toEqual([]);
    } finally {
      for (const pid of [child.pid, ...pids])
        if (pid !== undefined && alive(pid)) process.kill(pid, "SIGKILL");
    }
  },
);
