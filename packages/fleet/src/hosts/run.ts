// Running one command on many hosts at once, over ssh, and on this machine.
import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { homedir, hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { exec, type ExecResult, type Places } from "../io/index.ts";
import type { FleetTarget } from "./resolve.ts";
import { quote, shCommand, sshRun } from "./ssh.ts";

/**
 * Runs `words` so that it stops when the connection drops. The command can be anything: one that
 * ignores SIGTERM, or leaves children running. ssh's stdin gets a line and stays open, and sshd
 * closes it when the connection goes; the command is then told to stop, and killed two seconds
 * later. It runs in a process group of its own, which `setsid` gives it, or `perl` where there is
 * none, as on macOS, and the whole group is stopped; a host with neither stops only the command.
 */
const stoppable = (words: string) =>
  `{ exec 3<&0; g=-; if command -v setsid >/dev/null 2>&1; then setsid sh -c ${quote(words)} </dev/null 3<&- & elif command -v perl >/dev/null 2>&1; then perl -e 'setpgrp(0, 0); exec @ARGV' sh -c ${quote(words)} </dev/null 3<&- & else g=; ${words} </dev/null 3<&- & fi; p=$!; { read -r _ && { while read -r _; do :; done; { sleep 2; kill -s KILL -- $g$p; } & kill -s TERM -- $g$p; }; } <&3 >/dev/null 2>&1 & w=$!; exec 3<&-; wait $p; s=$?; kill $w 2>/dev/null; exit $s; }`;

/** What a command run with `runOnHosts` gave on one machine. */
export interface RunResult {
  host: string;
  /** The host answered over ssh, or it is this machine. */
  reachable: boolean;
  /** How the command exited; absent when the host was not reached or the command did not finish. */
  exitCode?: number;
  stdout: string;
  /** What the command wrote to stderr, without the run's own lines. */
  stderr: string;
  /** Why there is no exit code. */
  error?: string;
  /** The output went past what is kept, so `stdout` and `stderr` hold only its end. */
  truncated?: true;
}

/**
 * Runs `argv` over ssh on every target and, unless `here` is false, directly on this machine, from
 * the home folder where ssh starts a command; all at once. This machine comes first. No name says
 * for certain that a target is this machine (an ssh alias, its MagicDNS name and an address all can
 * be), so when the command runs here each host is asked instead: one that has this machine's name
 * and the folder made for this run, which only this user here can own, is left out. A host that is
 * offline, does not answer or cannot be tried is unreachable, with no exit code; a command still
 * running after `timeoutMs` has none either. Here it is stopped then, with what it started; over
 * ssh see `stoppable`. A command that exited keeps its code, even when something it left running
 * held its output open until then. With `here` "leave out" the command runs on no host that is this
 * machine, here or over ssh. Pass a resolver to verify routes with the exact command SSH will run.
 */
export async function runOnHosts(
  places: Places,
  targets: readonly FleetTarget[] | ((remoteCommand: string) => Promise<readonly FleetTarget[]>),
  argv: readonly [string, ...string[]],
  timeoutMs = 30_000,
  { here = true }: { here?: boolean | "leave out" } = {},
): Promise<RunResult[]> {
  const after = `${Math.round(timeoutMs / 1000)} s`;
  const cut = (run: ExecResult) => (run.truncated ? { truncated: true as const } : {});
  const finished = (host: string, run: ExecResult): RunResult => ({
    host,
    reachable: true,
    // The deadline kills a command that is still running, so one with a code exited by itself.
    ...(run.code !== null
      ? { exitCode: run.code }
      : run.timedOut
        ? { error: `timed out after ${after}, so the command was stopped` }
        : { error: "the command ended on a signal" }),
    stdout: run.stdout,
    stderr: run.stderr,
    ...cut(run),
  });
  const local = async (): Promise<RunResult> => {
    const [command, ...args] = argv;
    const run = await exec(command, args, {
      cwd: homedir(),
      timeoutMs,
      maxOutput: 64 * 1024 * 1024,
      // A signal gives the command a process group of its own, so the deadline stops what it started too.
      signal: new AbortController().signal,
    });
    // As sh says it, for a command it can't find or start.
    if (run.spawnError !== undefined)
      return {
        host: hostname(),
        reachable: true,
        exitCode: run.spawnError === "ENOENT" ? 127 : 126,
        stdout: "",
        stderr: `${command}: ${run.spawnError === "ENOENT" ? "command not found" : run.spawnError}\n`,
      };
    return finished(hostname(), run);
  };
  const words = argv.map(quote).join(" ");
  const own = here !== false ? await mkdtemp(join(tmpdir(), `${places.program}-run-`)) : undefined;
  // What this run tells fleet on stderr carries a random word, so nothing the command or what it
  // left running writes there can pass for it.
  const note = `${places.program}-fleet: ${randomBytes(8).toString("hex")}`;
  // A temp folder shared between machines shows the folder to both, so the name has to match too.
  const self =
    own === undefined
      ? ""
      : `if [ -O ${quote(own)} ] && [ "$(uname -n)" = ${quote(hostname())} ]; then echo "${note} self" >&2; exit 0; fi; `;
  // The command's own exit status goes to stderr too, since ssh exits 255 when the connection drops.
  const remoteCommand = shCommand(
    places,
    `echo "${note} answered" >&2; ${self}(${stoppable(words)}); s=$?; echo "${note} exit $s" >&2; exit $s`,
  );
  const remote = async ({ host, offline, error }: FleetTarget): Promise<RunResult | undefined> => {
    const unreachable = (why: string): RunResult => ({
      host,
      reachable: false,
      stdout: "",
      stderr: "",
      error: why,
    });
    if (error !== undefined) return unreachable(error);
    if (offline) return unreachable("offline in Tailscale");
    const tried = await sshRun(places, host, remoteCommand, timeoutMs);
    if ("error" in tried) return unreachable(tried.error);
    const { run } = tried;
    const told = (what: string) => new RegExp(`^${note} ${what}\r?\n?`, "m");
    if (told("self").test(run.stderr)) return undefined;
    const answered = told("answered").test(run.stderr);
    // The exit line follows stderr that may not end in a newline, and something the command left
    // running may write after it.
    const exited = new RegExp(`${note} exit (\\d+)\r?\n`).exec(run.stderr);
    const exit = exited?.[1];
    const before = run.stderr.slice(0, exited?.index);
    const later = exited === null ? "" : run.stderr.slice(exited.index + exited[0].length);
    const stderr =
      `${before}${later === "" || /(?:^|\n)$/.test(before) ? "" : "\n"}${later}`.replace(
        told("answered"),
        "",
      );
    if (!answered)
      return unreachable(
        run.timedOut
          ? `no answer within ${after}`
          : stderr.trim().split("\n").slice(-3).join(" ") || `ssh exited ${run.code}`,
      );
    // An exit line that got here is the command's, whatever kept the connection open after it.
    if (exit !== undefined)
      return {
        host,
        reachable: true,
        exitCode: Number(exit),
        stdout: run.stdout,
        stderr,
        ...cut(run),
      };
    return {
      host,
      reachable: true,
      error: run.timedOut
        ? `timed out after ${after}, so the command was told to stop`
        : "the connection dropped before the command finished",
      stdout: run.stdout,
      stderr,
      ...cut(run),
    };
  };
  try {
    const resolved = typeof targets === "function" ? await targets(remoteCommand) : targets;
    const results = await Promise.all([
      ...(here === true ? [local()] : []),
      ...resolved.map(remote),
    ]);
    return results.filter((result) => result !== undefined);
  } finally {
    if (own !== undefined) await rm(own, { recursive: true, force: true });
  }
}
