// Reaching a host over ssh: the command line, the script it carries, and where ssh's config sends it.
import { envName, exec, type ExecResult, notInstalled, type Places, program } from "../io/index.ts";
import { hostProblem, sshHostKey, sshTarget, tailnetHost } from "./names.ts";

export const quote = (script: string) => `'${script.replace(/'/g, `'\\''`)}'`;

const sshOptions = (timeoutMs: number) => [
  "-o",
  "BatchMode=yes",
  "-o",
  `ConnectTimeout=${Math.ceil(timeoutMs / 1000)}`,
];

function sshDestination(entry: string): string[] {
  if (!entry.startsWith("ssh://") || !entry.includes("[")) return ["--", entry];
  const { machine, user, port } = sshTarget(entry);
  return [...(user ? ["-l", user] : []), ...(port ? ["-p", port] : []), "--", machine];
}

/** The ssh to run: `ssh`, or the program `<PROGRAM>_SSH` names. */
const sshProgram = (places: Places) => {
  const variable = envName(places, "SSH");
  return { variable, ...program(variable, "ssh") };
};

/**
 * The command that runs `script` with sh on a host. sshd hands it to the user's login shell, which
 * may be fish, where `\\` in single quotes is an escape, or tcsh, which refuses a newline in them,
 * so the script goes as base64. Older macOS decodes with -D.
 */
export const shCommand = (places: Places, script: string) =>
  `sh -c 'e=${Buffer.from(script).toString("base64")}; if decoded=$(printf %s "$e" | base64 -d 2>/dev/null) || decoded=$(printf %s "$e" | base64 -D); then eval "$decoded"; else echo "${places.program}: could not decode the remote script with base64" >&2; exit 1; fi'`;

/**
 * Runs `remoteCommand` on `host` over ssh, or says why ssh could not try: the name is not one ssh
 * takes, or ssh is not installed. stdin gets one line and stays open, so a remote command can
 * watch it to learn that the connection dropped.
 */
export async function sshRun(
  places: Places,
  host: string,
  remoteCommand: string,
  timeoutMs: number,
): Promise<{ run: ExecResult } | { error: string }> {
  const problem = hostProblem(host);
  if (problem) return { error: problem };
  const { command, prefix, variable } = sshProgram(places);
  const args = [
    ...prefix,
    ...sshOptions(timeoutMs),
    // hostProblem already refuses a leading "-"; this keeps ssh from reading any host as an option.
    ...sshDestination(host),
    remoteCommand,
  ];
  // Output is read whole, so it is not cut to the default tail. stdin stays open for `watched`.
  // stderr keeps its start too, where the host's `answered` line is, however much follows it.
  const run = await exec(command, args, {
    timeoutMs,
    maxOutput: 64 * 1024 * 1024,
    stderrHead: 64 * 1024,
    input: "fleet\n",
    holdStdin: true,
  });
  if (run.spawnError === "ENOENT") return { error: notInstalled(command, "ssh", variable) };
  return { run };
}

/**
 * Where `ssh -G` says `entry` goes once ssh's config is applied, or undefined when it goes through
 * a proxy, names no tailnet host, or ssh does not say within `budget`.
 */
export async function effectiveDestination(
  places: Places,
  entry: string,
  remoteCommand: string,
  timeoutMs: number,
  budget: number,
) {
  if (hostProblem(entry) || budget <= 0) return undefined;
  const { command, prefix } = sshProgram(places);
  const run = await exec(
    command,
    [...prefix, "-G", ...sshOptions(timeoutMs), ...sshDestination(entry), remoteCommand],
    {
      timeoutMs: budget,
    },
  );
  if (run.code !== 0 || run.timedOut || run.truncated) return undefined;
  if (/^proxy(?:command|jump) (?!none\r?$)/im.test(run.stdout)) return undefined;
  const name = /^hostname (\S+)\r?$/m.exec(run.stdout)?.[1];
  if (!name || !tailnetHost(name.replace(/\.$/, ""))) return undefined;
  return {
    name,
    user: /^user (\S+)\r?$/m.exec(run.stdout)?.[1],
    port: /^port (\d+)\r?$/m.exec(run.stdout)?.[1],
    family: /^addressfamily (inet6?)\r?$/m.exec(run.stdout)?.[1],
  };
}

export type EffectiveDestination = NonNullable<Awaited<ReturnType<typeof effectiveDestination>>>;

export function endpointKey({ name, user, port }: EffectiveDestination) {
  return user && port ? JSON.stringify([sshHostKey(name), user, port]) : undefined;
}

export function retryRouteKey(target: EffectiveDestination) {
  const endpoint = endpointKey(target);
  return endpoint && JSON.stringify([endpoint, target.family]);
}

/**
 * The endpoint (machine, user and port) and the route (the endpoint and its address family) ssh's
 * config gives `host` for `remoteCommand`, each undefined when ssh cannot say for certain. A
 * retry compares them with the ones `resolveHosts` recorded, to run only on the machine it chose.
 */
export async function sshRoute(
  places: Places,
  host: string,
  remoteCommand: string,
  timeoutMs: number,
  budget: number,
): Promise<{ endpoint?: string; route?: string }> {
  const target = await effectiveDestination(places, host, remoteCommand, timeoutMs, budget);
  return target ? { endpoint: endpointKey(target), route: retryRouteKey(target) } : {};
}
