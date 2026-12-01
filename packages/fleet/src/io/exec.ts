import { AsyncLocalStorage } from "node:async_hooks";
import { spawn, spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import { closeSync, openSync, readdirSync, readFileSync, readlinkSync } from "node:fs";

const execScope = new AsyncLocalStorage<{ signal: AbortSignal; pending: Set<Promise<void>> }>();

export function execSignal(signal?: AbortSignal): AbortSignal | undefined {
  const scoped = execScope.getStore()?.signal;
  return scoped && signal ? AbortSignal.any([scoped, signal]) : (signal ?? scoped);
}

export function hasControllingTerminal(): boolean {
  if (process.platform === "win32") return false;
  try {
    closeSync(openSync("/dev/tty", "r"));
    return true;
  } catch {
    return false;
  }
}

export function withExecSignal<T>(
  signal: AbortSignal,
  work: (settled: () => Promise<void>) => T,
): T {
  const pending = new Set<Promise<void>>();
  return execScope.run({ signal, pending }, () =>
    work(async () => {
      while (pending.size) await Promise.all(pending);
    }),
  );
}

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  /** Output went past `maxOutput`, so only its end was kept. */
  truncated: boolean;
  /** Why the command could not start, such as `ENOENT` when it is not installed. */
  spawnError?: string;
}

export interface ExecOptions {
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  input?: string;
  /** Writes `input` and keeps stdin open until the command exits, so it can tell when we are gone. */
  holdStdin?: boolean;
  timeoutMs?: number;
  shell?: boolean;
  signal?: AbortSignal;
  keepTerminal?: boolean;
  /** Characters of stdout and of stderr to keep, from the end. Defaults to 1 MiB each. */
  maxOutput?: number;
  /** Characters of stderr to keep from the start as well, so the lines a command writes first survive. */
  stderrHead?: number;
}

const DEFAULT_MAX_OUTPUT = 1024 * 1024;

/** Keeps the last `max` characters of a stream, and its first `headMax`, without holding all of it. */
class Tail {
  private head = "";
  private chunks: string[] = [];
  private size = 0;
  truncated = false;
  private readonly max: number;
  private readonly headMax: number;
  constructor(max: number, headMax = 0) {
    this.max = max;
    this.headMax = headMax;
  }
  push(chunk: string) {
    if (this.head.length < this.headMax) {
      const taken = chunk.slice(0, this.headMax - this.head.length);
      this.head += taken;
      chunk = chunk.slice(taken.length);
      if (!chunk) return;
    }
    this.chunks.push(chunk);
    this.size += chunk.length;
    if (this.size > this.max * 2) this.trim();
  }
  private trim() {
    const text = this.chunks.join("");
    if (text.length > this.max) {
      this.truncated = true;
      this.chunks = [text.slice(-this.max)];
      this.size = this.max;
    }
  }
  toString() {
    this.trim();
    // A line of its own where the middle went, so the two halves do not read as one line.
    const cut = this.head && this.truncated ? "\n[...]\n" : "";
    return this.head + cut + this.chunks.join("");
  }
}

// Shell commands and cancellable background jobs run in their own process group on POSIX, so
// stopping them also stops their children. Those groups don't get Ctrl-C, so it is passed on.
// Ordinary foreground commands stay in ours so SSH can still prompt on the terminal. A signal sent
// to this process alone reaches neither, so both are stopped when one arrives.
const groups = new Set<number>();
const FORWARDED = ["SIGINT", "SIGTERM", "SIGHUP"] as const;
function forward(signal: NodeJS.Signals) {
  for (const pid of groups) killGroup(pid, signal);
  for (const child of foreground) if (child.pid !== undefined) killForegroundTree(child.pid);
  for (const name of FORWARDED) process.removeListener(name, forward);
  process.kill(process.pid, signal);
}

function killGroup(pid: number, signal: NodeJS.Signals) {
  try {
    process.kill(-pid, signal);
  } catch {}
}

/** Every command running now, so a sync stopped for taking too long stops them too. */
const running = new Set<ChildProcess>();
/** Commands that keep the terminal: in our process group, stopped by walking what they started. */
const foreground = new Set<ChildProcess>();

/**
 * Whether a command in our process group can be stopped with everything it started. Linux lists
 * processes by PID, which only names ours when /proc shows this PID namespace.
 */
const foregroundCancellable = () => process.platform !== "linux" || procfsUsesLocalPids();

/** Kills every command `exec` started that is still running, and what they started. */
export function stopAll() {
  for (const child of running) killTree(child);
}

function killTree(child: ChildProcess) {
  if (child.pid === undefined) return;
  if (groups.has(child.pid)) killGroup(child.pid, "SIGKILL");
  else if (foreground.has(child)) killForegroundTree(child.pid);
  else if (process.platform === "win32") {
    spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
      windowsHide: true,
      stdio: "ignore",
    }).on("error", () => {});
    child.kill("SIGKILL");
  } else child.kill("SIGKILL");
}

function procfsProcesses(): [pid: number, parent: number][] {
  const processes: [number, number][] = [];
  for (const entry of readdirSync("/proc")) {
    if (!/^\d+$/.test(entry)) continue;
    try {
      const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
      const [, parent] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
      if (parent) processes.push([Number(entry), Number(parent)]);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== "ENOENT" && code !== "ESRCH" && code !== "EACCES" && code !== "EPERM")
        throw error;
    }
  }
  return processes;
}

function procfsUsesLocalPids(): boolean {
  try {
    const status = readFileSync("/proc/self/status", "utf8");
    const namespacePids = /^NStgid:([^\r\n]*)/m.exec(status);
    if (namespacePids) return namespacePids[1]?.trim() === String(process.pid);

    const namespace = readlinkSync("/proc/self/ns/pid");
    return /^pid:\[\d+\]$/.test(namespace) && readlinkSync("/proc/1/ns/pid") === namespace;
  } catch {
    return false;
  }
}

function processTable(): [pid: number, parent: number][] | undefined {
  if (process.platform === "linux" && !procfsUsesLocalPids()) {
    process.emitWarning(
      "Could not enumerate foreground Git helpers for cancellation (cannot verify the /proc PID namespace)",
    );
    return;
  }
  const failures: string[] = [];
  for (const command of ["/bin/ps", "ps", "/usr/bin/ps"]) {
    const result = spawnSync(command, ["-A", "-o", "pid=", "-o", "ppid="], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 1000,
      killSignal: "SIGKILL",
    });
    if (!result.error && result.status === 0 && result.stdout.trim()) {
      return result.stdout
        .trim()
        .split("\n")
        .flatMap((line): [number, number][] => {
          const [pid, parent] = line.trim().split(/\s+/).map(Number);
          return pid && parent !== undefined && Number.isInteger(parent) ? [[pid, parent]] : [];
        });
    }
    failures.push(
      `${command}: ${result.error?.message ?? (result.stderr?.trim() || result.status)}`,
    );
  }
  if (process.platform === "linux") {
    try {
      return procfsProcesses();
    } catch (error) {
      failures.push(String(error));
    }
  }
  process.emitWarning(
    `Could not enumerate foreground Git helpers for cancellation (${failures.join("; ")})`,
  );
}

/** Freeze the foreground Git tree before killing it, without signaling the caller's group. */
function killForegroundTree(root: number) {
  const signal = (pid: number, name: NodeJS.Signals) => {
    try {
      process.kill(pid, name);
    } catch {}
  };
  const stopped = new Set([root]);
  signal(root, "SIGSTOP");
  try {
    for (let previous = 0; previous < stopped.size;) {
      previous = stopped.size;
      const table = processTable();
      if (table === undefined) break;
      const children = new Map<number, number[]>();
      for (const [pid, parent] of table) {
        const siblings = children.get(parent);
        if (siblings) siblings.push(pid);
        else children.set(parent, [pid]);
      }
      for (const parent of stopped) {
        for (const pid of children.get(parent) ?? []) {
          if (stopped.has(pid)) continue;
          signal(pid, "SIGSTOP");
          stopped.add(pid);
        }
      }
    }
  } finally {
    for (const pid of [...stopped].reverse()) signal(pid, "SIGKILL");
  }
}

/**
 * Runs a command to completion and collects the end of its output. Never throws for a non-zero
 * exit. On timeout the command and every process it started are killed, and the result comes
 * back once the command exits, even if something it started still holds its output open.
 */
export function exec(command: string, args: readonly string[], options: ExecOptions = {}) {
  const scope = execScope.getStore();
  const result = new Promise<ExecResult>((resolve, reject) => {
    const signal = execSignal(options.signal);
    signal?.throwIfAborted();
    // A command that can't be stopped whole in our group gets its own, and loses the terminal.
    const keepTerminal =
      options.keepTerminal === true && process.platform !== "win32" && foregroundCancellable();
    const group =
      process.platform !== "win32" &&
      !keepTerminal &&
      (options.shell === true || signal !== undefined || options.keepTerminal === true);
    const spawnOptions: SpawnOptions = {
      cwd: options.cwd,
      env: options.env ?? process.env,
      shell: options.shell ?? false,
      windowsHide: true,
      detached: group,
    };
    const child = spawn(command, args, spawnOptions);
    running.add(child);
    const max = options.maxOutput ?? DEFAULT_MAX_OUTPUT;
    const stdout = new Tail(max);
    const stderr = new Tail(max, options.stderrHead);
    let timedOut = false;
    let done = false;
    let stopping: Promise<void> | undefined;
    let exited = false;
    if ((group || keepTerminal) && child.pid !== undefined) {
      if (groups.size === 0 && foreground.size === 0)
        for (const name of FORWARDED) process.on(name, forward);
      if (group) groups.add(child.pid);
      else foreground.add(child);
    }
    const unlisten = () => {
      if (groups.size === 0 && foreground.size === 0)
        for (const name of FORWARDED) process.removeListener(name, forward);
    };
    const unwatchForeground = () => {
      if (foreground.delete(child)) unlisten();
    };
    const finish = (code: number | null, error?: Error) => {
      if (done) return;
      done = true;
      running.delete(child);
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
      unwatchForeground();
      // Only its own entry: by now its PID may be the group of a command started since.
      if (group && child.pid !== undefined && groups.delete(child.pid)) unlisten();
      child.stdin?.destroy();
      child.stdout?.destroy();
      child.stderr?.destroy();
      if (signal?.aborted) {
        reject(signal.reason);
        return;
      }
      const err = stderr.toString();
      resolve({
        code,
        stdout: stdout.toString(),
        stderr: error && !err ? error.message : err,
        timedOut,
        truncated: stdout.truncated || stderr.truncated,
        spawnError: (error as NodeJS.ErrnoException | undefined)?.code,
      });
    };
    const finishStopped = () => {
      if (exited && stopping) void stopping.then(() => finish(null));
    };
    const abort = () => {
      clearTimeout(timer);
      stopping = new Promise<void>((stopped) => {
        if (process.platform !== "win32" || child.pid === undefined) {
          killTree(child);
          stopped();
          return;
        }
        const killer = spawn("taskkill", ["/pid", String(child.pid), "/t", "/f"], {
          windowsHide: true,
          stdio: "ignore",
        });
        killer.on("error", () => child.kill("SIGKILL"));
        killer.on("close", (code) => {
          if (code !== 0) child.kill("SIGKILL");
          stopped();
        });
      });
      finishStopped();
    };
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => stdout.push(chunk));
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => stderr.push(chunk));
    const timer = options.timeoutMs
      ? setTimeout(() => {
          timedOut = true;
          killTree(child);
          // The command exited, and something it started still holds its output open.
          if (exited) finish(child.exitCode);
        }, options.timeoutMs)
      : undefined;
    child.on("error", (error) => {
      exited = true;
      if (stopping) finishStopped();
      else finish(null, error);
    });
    child.on("close", (code) => {
      if (!stopping) finish(code);
    });
    // After a timeout, output pipes held by orphaned grandchildren must not keep us waiting.
    child.on("exit", (code) => {
      exited = true;
      // Its PID is free to name another process from here on, whatever still holds its output.
      unwatchForeground();
      if (stopping) finishStopped();
      else if (timedOut) finish(code);
    });
    signal?.addEventListener("abort", abort, { once: true });
    child.stdin?.on("error", () => {});
    if (options.holdStdin) child.stdin?.write(options.input ?? "");
    else child.stdin?.end(options.input ?? "");
  });
  if (scope) {
    const settled = result.then(
      () => undefined,
      () => undefined,
    );
    scope.pending.add(settled);
    void settled.then(() => scope.pending.delete(settled));
  }
  return result;
}

const GIT_SLOW = ["-c", "http.lowSpeedLimit=1000", "-c", "http.lowSpeedTime=60"];

const GIT_ENV = { GIT_TERMINAL_PROMPT: "0", GIT_ASKPASS: "", SSH_ASKPASS: "", LC_ALL: "C" };

export class GitError extends Error {
  readonly args: readonly string[];
  readonly result: ExecResult;
  constructor(args: readonly string[], result: ExecResult) {
    super(
      result.spawnError === "ENOENT"
        ? "git is not installed, or not on PATH; install git to fetch this source"
        : result.timedOut
          ? `git ${args.join(" ")} did not finish in time, so it was stopped${result.stderr.trim() ? `: ${result.stderr.trim()}` : ""}`
          : `git ${args.join(" ")} failed: ${(result.stderr || result.stdout).trim()}`,
    );
    this.args = args;
    this.result = result;
  }
}

/** Runs git without prompts; throws GitError on a non-zero exit unless `allowFail`. */
export async function git(
  args: readonly string[],
  options: {
    cwd?: string;
    timeoutMs?: number;
    allowFail?: boolean;
    input?: string;
    indexFile?: string;
    noFetch?: boolean;
    signal?: AbortSignal;
    keepTerminal?: boolean;
  } = {},
): Promise<ExecResult> {
  const env: NodeJS.ProcessEnv = { ...process.env, ...GIT_ENV };
  for (const key of Object.keys(env)) {
    const name = key.toUpperCase();
    if (
      name === "GIT_CONFIG" ||
      (options.noFetch && (name === "GIT_ALLOW_PROTOCOL" || name === "GIT_NO_LAZY_FETCH"))
    )
      delete env[key];
  }
  if (options.noFetch) {
    env.GIT_NO_LAZY_FETCH = "1";
    env.GIT_ALLOW_PROTOCOL = "";
  }
  if (options.indexFile !== undefined) env.GIT_INDEX_FILE = options.indexFile;
  // Git for Windows writes no path past 260 characters without core.longpaths, and a program's
  // cache sits deep under HOME. Other systems ignore it.
  // A remote that stops sending: under 1 KB/s for a minute ends the transfer, over http(s). Other
  // transports, such as ssh, end at the timeout.
  const result = await exec("git", ["-c", "core.longpaths=true", ...GIT_SLOW, ...args], {
    cwd: options.cwd,
    input: options.input,
    timeoutMs: options.timeoutMs ?? 120_000,
    signal: options.signal,
    keepTerminal:
      options.keepTerminal === true &&
      options.signal === undefined &&
      execSignal() !== undefined &&
      hasControllingTerminal(),
    env,
    // File lists are parsed whole; a cut one would be wrong, not just short.
    maxOutput: Number.POSITIVE_INFINITY,
  });
  options.signal?.throwIfAborted();
  if (result.code !== 0 && !options.allowFail) throw new GitError(args, result);
  return result;
}

export const gitOut = async (args: readonly string[], cwd?: string) =>
  (await git(args, { cwd })).stdout.trim();
