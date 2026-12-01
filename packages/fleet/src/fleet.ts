import {
  type FleetTarget,
  isTag,
  notInFleet as notInHosts,
  resolveHosts,
  shCommand,
  sshRoute,
  sshRun,
  stableCacheKey,
} from "./hosts/index.ts";
import { dict, isRecord, readJsonOrNothing, writeJson } from "./io/index.ts";
import { paths, places } from "./paths.ts";
import type { FleetrcReport } from "./report-format.ts";
import { LEGACY_FLEET, reportVersion } from "./legacy.ts";

export type FleetAction = "status" | "sync" | "upgrade" | "init";

type FleetInvocation = {
  action: FleetAction;
  version: string;
  dryRun?: boolean;
  setup?: InitSetup;
  remoteCommand?: string;
};

export interface HostResult {
  host: string;
  /** The Tailscale tag the host came from, for a host a `tag:` entry expanded to. */
  via?: string;
  /** The host answered over ssh. */
  reachable: boolean;
  /** False when fleetrc could not try the host: ssh is not installed, or the name is not one ssh takes. */
  checked: boolean;
  /** The host's last run, fresh or from the local cache when unreachable. */
  lastRun?: Pick<FleetrcReport, "finishedAt" | "ok" | "fleetrc" | "host"> & {
    skills: number;
    held: string[];
    errors: string[];
    sources: Record<string, string | undefined>;
    sourceStatuses?: Record<string, string | undefined>;
  };
  /** `fleet upgrade`: the version the host ran before, when known, and the one it runs now. */
  upgrade?: { from?: string; to: string };
  /** `fleet init`: the host was set up now, or already had this manifest and only synced. */
  setup?: "set up" | "already set up";
  error?: string;
  behind: string[];
}

const STATE = '"${XDG_STATE_HOME:-$HOME/.local/state}/fleetrc"';
/** The state folder of fleetrc's old name, on a host not yet moved (migrate.ts). */
const OLD_STATE = LEGACY_FLEET.state;

/** What a host prints, instead of a report, when it cannot give one. */
const NOTE = "fleetrc-fleet:";
const HOST_NOTES = {
  "never-synced": undefined,
  "not-installed": "fleetrc is not installed there; run `npx fleetrc init <manifest>` on it",
  "node-gone":
    "fleetrc is installed there, but the node its launcher and timer run is gone, as after a Node.js upgrade; run `npx fleetrc@latest self-install` on it",
  "no-node":
    "fleetrc is not installed there, and node is not on the PATH ssh commands get; install Node.js 22.12 or newer, then run `npx fleetrc init <manifest>` on it",
  "no-npx":
    "node is there, but npx is not on the PATH ssh commands get; install Node.js 22.12 or newer with npm, then run `fleetrc fleet init` again",
  "init-no-node":
    "node is not on the PATH ssh commands get; install Node.js 22.12 or newer, then run `fleetrc fleet init` again",
  /** `fleet init` says which manifest, from the host's `has` line. */
  "other-manifest": "it has another manifest; pass --force to set it up with this one",
  "unreadable-config": "could not read the host's fleetrc config; check config.json there",
  "local-manifest": "the requested manifest resolves to a local path on the host",
} as const;

/**
 * Told to stderr first, so a timeout can tell a host that answered and was slow from one that never
 * answered.
 */
const ANSWERED = `echo "${NOTE} answered" >&2`;
/** The version the installed launcher runs, told to stderr before `fleet upgrade` replaces it. */
const WAS = `if [ -x "$l" ]; then echo "${NOTE} was $("$l" --version </dev/null 2>/dev/null)" >&2; fi`;
/** The version the launcher runs once `fleet upgrade` installed it, told before the sync that follows, which may fail. */
const NOW = `echo "${NOTE} now $("$l" --version </dev/null 2>/dev/null)" >&2`;

/**
 * Runs `command`, a simple command, so that it stops when the connection drops. Without a tty sshd
 * sends no SIGHUP, and a sync prints nothing until it ends, so it would run on, holding the sync
 * lock, after fleet's timeout killed ssh. fleet writes a line to stdin and holds it open; sshd closes
 * it when the connection goes, and the watcher then kills the command. A stdin that ends before any
 * line, as with `ssh -n`, leaves the command alone. A background list reads /dev/null unless told
 * otherwise, hence fd 3.
 */
const watched = (command: string) =>
  `{ exec 3<&0; ${command} </dev/null 3<&- & p=$!; { read -r _ && { while read -r _; do :; done; kill $p; }; } <&3 >/dev/null 2>&1 & w=$!; exec 3<&-; wait $p; s=$?; kill $w 2>/dev/null; exit $s; }`;

/** Finds fleetrc on the host: the installed launcher, else a `fleetrc` on PATH. */
const FIND = `f=${STATE}/bin/fleetrc; [ -x "$f" ] || f=${OLD_STATE}/${LEGACY_FLEET.launcher}; [ -x "$f" ] || f=$(command -v fleetrc) || f=`;
/**
 * The node the installed launcher runs, in `n` when it is still there. ssh runs commands in a
 * non-interactive shell, without what ~/.zprofile or ~/.bashrc add to PATH (on macOS PATH is
 * /usr/bin:/bin:/usr/sbin:/sbin), so the launcher's node is the one to trust. The launcher's line is
 * `exec "<node>" "<cli>" "$@"`, with `\`, `"`, `$` and a backtick escaped by a backslash. A node
 * the launcher names that is gone, as after a Node.js upgrade, is in `g`.
 */
const LAUNCHER_NODE = `l=${STATE}/bin/fleetrc; [ -f "$l" ] || [ ! -f ${OLD_STATE}/${LEGACY_FLEET.launcher} ] || l=${OLD_STATE}/${LEGACY_FLEET.launcher}; n=; g=; if [ -f "$l" ]; then n=$(sed -n 's/^exec "\\([^"]*\\)" .*/\\1/p' "$l" | sed 's/\\\\\\(.\\)/\\1/g'); if [ -n "$n" ] && [ ! -x "$n" ]; then g=$n; n=; fi; fi`;
/**
 * npx in `x`: the one next to the launcher's node, with that node first on PATH for npx's own
 * `#!/usr/bin/env node`, else the one on PATH.
 */
const NPX = `x=; if [ -n "$n" ] && [ -x "\${n%/*}/npx" ]; then x="\${n%/*}/npx"; PATH="\${n%/*}:$PATH"; export PATH; elif command -v npx >/dev/null 2>&1; then x=npx; fi`;
/**
 * Read the host's config into `m` with the launcher's Node or the one on PATH. Only a missing
 * config or one without a manifest is treated as unconfigured.
 */
const CONFIGURED = `case "\${XDG_CONFIG_HOME:-}" in /*) c="$XDG_CONFIG_HOME";; *) c="$HOME/.config";; esac; cf="$c/fleetrc/config.json"; [ -f "$cf" ] || [ ! -f "$c/${LEGACY_FLEET.config}" ] || cf="$c/${LEGACY_FLEET.config}"; k=\${n:-node}; m=$("$k" -e '
  let text;
  try { text = require("node:fs").readFileSync(process.argv[1], "utf8"); }
  catch (error) { if (error.code === "ENOENT") process.exit(0); throw error; }
  const config = JSON.parse(text.replace(/^\uFEFF/, ""));
  if (!config || typeof config !== "object" || Array.isArray(config)) process.exit(1);
  const spec = config.manifest;
  if (spec !== undefined) {
    if (typeof spec !== "string" || !spec || /[\\r\\n\\0]/.test(spec)) process.exit(1);
    process.stdout.write(spec);
  }
' "$cf" </dev/null 2>/dev/null)`;

const NOT_SHADOWED = `const {statSync}=require("node:fs");
const {join,resolve}=require("node:path");
const {homedir}=require("node:os");
const spec=process.argv[1];
const local=(value)=>value==="~"?homedir():/^~[/\\\\]/.test(value)?join(homedir(),value.slice(2)):resolve(value);
const stat=(path)=>{try{return statSync(path)}catch(error){if(!["ENOENT","ENOTDIR"].includes(error.code))throw error}};
if(stat(local(spec)))process.exit(1);
const scheme=spec.indexOf("://");
const separator=spec.indexOf("//",scheme<0?0:scheme+3);
if(separator>=0){const repo=local(spec.slice(0,separator));if(stat(repo)?.isDirectory() && stat(join(repo,"HEAD"))?.isFile() && stat(join(repo,"objects")) && stat(join(repo,"refs")))process.exit(1)}`;
/** Prints why there is no fleetrc to run. */
const MISSING = `if command -v node >/dev/null 2>&1; then echo "${NOTE} not-installed"; else echo "${NOTE} no-node"; fi`;

/** What `fleet init` sets a host up with. */
export interface InitSetup {
  /** The manifest spec, as this machine's config.json keeps it. */
  spec: string;
  /** Options for the host's `init`: --copy, --no-copy, --timer, --no-hooks, --force. */
  flags: readonly string[];
  /** Set the host up even when its config.json names another manifest. */
  force: boolean;
  /** Whether a manifest spec a host's config.json names is `spec` in another spelling. */
  same: (configured: string) => boolean;
  /** An equivalent spelling already read from the host; it must still match on retry. */
  expectedConfig?: string;
}

/**
 * The npx arguments that run `fleetrc init` on a host: this version from npm, or the package
 * FLEETRC_PACKAGE names (a tarball, a URL or a pkg.pr.new preview).
 */
export function initArgs(version: string, { spec, flags }: InitSetup): string[] {
  const pkg = process.env.FLEETRC_PACKAGE || `fleetrc@${version}`;
  return ["-y", "--package", pkg, "--", "fleetrc", "init", spec, ...flags];
}

/** The npx arguments that run `fleetrc self-install` on a host, from the package `initArgs` names. */
export function upgradeArgs(version: string): string[] {
  const pkg = process.env.FLEETRC_PACKAGE || `fleetrc@${version}`;
  return ["-y", "--package", pkg, "--", "fleetrc", "self-install"];
}

/** `npx <args>` as a person would type it, quoting only the words a shell would split. */
export const commandLine = (args: readonly string[]) =>
  ["npx", ...args.map((arg) => (/^[\w@%+=:,./-]+$/.test(arg) ? arg : quote(arg)))].join(" ");

/**
 * The POSIX sh script each action runs on a host. A dry run asks the host's sync for one too.
 * `init` needs `setup`.
 */
export function remoteScript(
  action: FleetAction,
  version: string,
  { dryRun = false, setup }: { dryRun?: boolean; setup?: InitSetup } = {},
): string {
  switch (action) {
    case "status":
      return `${ANSWERED}; r=${STATE}/last-run.json; [ -f "$r" ] || [ ! -f ${OLD_STATE}/last-run.json ] || r=${OLD_STATE}/last-run.json; if [ -f "$r" ]; then cat "$r"; else ${FIND}; if [ -n "$f" ]; then echo "${NOTE} never-synced"; else ${MISSING}; fi; fi`;
    case "sync":
      return `${ANSWERED}; ${LAUNCHER_NODE}; ${FIND}; if [ -n "$g" ] && [ "$f" = "$l" ]; then echo "${NOTE} node-gone"; elif [ -n "$f" ]; then ${watched(`"$f" sync --json${dryRun ? " --dry-run" : ""}`)}; else ${MISSING}; fi`;
    case "upgrade":
      // self-install moves a host with the old name's install first, launcher included.
      return `${ANSWERED}; ${LAUNCHER_NODE}; ${WAS}; ${NPX}; if [ -n "$x" ]; then "$x" ${upgradeArgs(version).map(quote).join(" ")} </dev/null && l=${STATE}/bin/fleetrc && ${NOW} && ${watched('"$l" sync --json')}; elif [ -n "$g" ]; then echo "${NOTE} node-gone"; else echo "${NOTE} no-node"; fi`;
    case "init": {
      if (!setup) throw new Error("remoteScript: init needs a setup");
      // A relative FLEETRC_PACKAGE is a path from the login folder, which `cd /` leaves.
      const word = (arg: string, i: number) =>
        i === 2 && (/^\.\.?\//.test(arg) || /^[^/:@]*\.(?:tgz|tar\.gz|tar)$/i.test(arg))
          ? `"$o"/${quote(arg)}`
          : quote(arg);
      const init = ['"$x"', ...initArgs(version, setup).map(word), "--json"].join(" ");
      const expected = quote(setup.expectedConfig ?? setup.spec);
      const unshadowed = (spec: string) =>
        `"$k" -e ${quote(NOT_SHADOWED)} -- ${spec} </dev/null 2>/dev/null`;
      const already =
        setup.flags.length === 0
          ? `if [ "$m" = ${expected} ] && [ -n "$f" ] && [ -z "$g" ] && [ ! -e ${STATE}/init-pending ]; then echo "${NOTE} already" >&2; ${watched('"$f" sync --json')}; fi;`
          : "";
      const mismatch = `${setup.expectedConfig === undefined ? '[ -n "$m" ] && ' : ""}{ [ "$m" != ${expected} ] || ! ${unshadowed('"$m"')}; }`;
      const other = setup.force
        ? ""
        : `if ${mismatch}; then printf '%s has %s\\n' "${NOTE}" "$m" >&2; echo "${NOTE} other-manifest"; exit; fi;`;
      return `${ANSWERED}; case "\${XDG_STATE_HOME:-}" in /*) ;; *) unset XDG_STATE_HOME;; esac; ${LAUNCHER_NODE}; ${FIND}; ${NPX}; if [ -z "$n" ] && ! command -v node >/dev/null 2>&1; then echo "${NOTE} init-no-node"; exit; fi; if ! { ${CONFIGURED}; }; then echo "${NOTE} unreadable-config"; exit; fi; ${other} ${already} if [ -n "$x" ]; then o=$(pwd) && cd / || exit 1; if ! ${unshadowed(quote(setup.spec))}; then echo "${NOTE} local-manifest"; exit; fi; ${watched(init)}; else echo "${NOTE} no-npx"; fi`;
    }
    default: {
      const exhaustive: never = action;
      return exhaustive;
    }
  }
}

/**
 * Why hosts cannot install this version with npx, or undefined when they can or the registry
 * cannot be asked. 0.0.0 is the version in the repository, which development and preview builds
 * carry; any other version is looked up on the registry npm uses.
 */
export async function unpublished(
  version: string,
  command: "upgrade" | "init" = "upgrade",
): Promise<string | undefined> {
  const fix =
    command === "upgrade"
      ? "run the upgrade from a release, such as `npx fleetrc@latest fleet upgrade`"
      : "run it from a release, such as `npx fleetrc@latest fleet init`, or name a package hosts can install in FLEETRC_PACKAGE";
  if (version === "0.0.0")
    return `this fleetrc is a development or preview build (0.0.0), which hosts cannot install from npm; ${fix}`;
  const registry = (process.env.npm_config_registry || "https://registry.npmjs.org").replace(
    /\/+$/,
    "",
  );
  try {
    const response = await fetch(`${registry}/fleetrc/${encodeURIComponent(version)}`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (response.status === 404) return `fleetrc ${version} is not on ${registry}; ${fix}`;
  } catch {}
  return undefined;
}

const quote = (script: string) => `'${script.replace(/'/g, `'\\''`)}'`;

function summarize(raw: unknown): HostResult["lastRun"] {
  if (!isRecord(raw) || typeof raw.finishedAt !== "string") return undefined;
  // A report has skills.total; the cached summary has the number itself.
  const skills =
    typeof raw.skills === "number"
      ? raw.skills
      : isRecord(raw.skills) && typeof raw.skills.total === "number"
        ? raw.skills.total
        : 0;
  const held = Array.isArray(raw.held)
    ? raw.held.flatMap((entry: unknown) =>
        typeof entry === "string"
          ? [entry]
          : isRecord(entry) && typeof entry.source === "string"
            ? [entry.source]
            : [],
      )
    : [];
  const errors = Array.isArray(raw.errors)
    ? raw.errors.filter((error): error is string => typeof error === "string")
    : [];
  const sources = dict<string | undefined>();
  const sourceStatuses = dict<string>();
  if (Array.isArray(raw.sources)) {
    for (const source of raw.sources) {
      if (!isRecord(source) || typeof source.id !== "string") continue;
      sources[source.id] = typeof source.to === "string" ? source.to : undefined;
      if (typeof source.status === "string") sourceStatuses[source.id] = source.status;
    }
  } else if (isRecord(raw.sources)) {
    for (const [id, commit] of Object.entries(raw.sources))
      sources[id] = typeof commit === "string" ? commit : undefined;
    if (isRecord(raw.sourceStatuses))
      for (const [id, status] of Object.entries(raw.sourceStatuses))
        if (typeof status === "string") sourceStatuses[id] = status;
  }
  return {
    host: typeof raw.host === "string" ? raw.host : "",
    finishedAt: raw.finishedAt,
    ok: raw.ok === true,
    fleetrc: reportVersion(raw, "fleetrc"),
    skills,
    held,
    errors,
    sources,
    ...(Object.keys(sourceStatuses).length ? { sourceStatuses } : {}),
  };
}

type CachedRun = {
  run: NonNullable<HostResult["lastRun"]>;
  destinations?: string[];
  endpoint?: string;
};

function readCache(): Record<string, CachedRun> {
  const raw = readJsonOrNothing(paths.fleet());
  const cache = dict<CachedRun>();
  if (isRecord(raw))
    for (const [host, entry] of Object.entries(raw)) {
      const run = summarize(entry);
      if (run && isRecord(entry)) {
        const destinations = Array.isArray(entry.destinations)
          ? entry.destinations.filter((value) => typeof value === "string")
          : typeof entry.destination === "string"
            ? [entry.destination]
            : undefined;
        cache[host] = {
          run,
          destinations,
          endpoint: typeof entry.endpoint === "string" ? entry.endpoint : undefined,
        };
      }
    }
  return cache;
}

const sshRemoteCommand = (
  action: FleetAction,
  version: string,
  dryRun: boolean,
  setup?: InitSetup,
) => shCommand(places(), remoteScript(action, version, { dryRun, setup }));

/**
 * fleetrc's `resolveHosts`: each host is checked with the command `action` runs there, and against
 * the Tailscale peers fleet.json remembers.
 */
export function resolveFleet(
  entries: readonly string[],
  addresses?: (name: string) => Promise<string[]>,
  timeoutMs = 30_000,
  { action, version, dryRun = false, setup, remoteCommand }: FleetInvocation = {
    action: "status",
    version: "0.0.0",
  },
  coveredByTags?: Set<string>,
) {
  return resolveHosts(places(), entries, {
    remoteCommand: remoteCommand ?? sshRemoteCommand(action, version, dryRun, setup),
    // Only a named host can be one of a remembered peer's destinations.
    cached: entries.some((entry) => !isTag(entry)) ? readCache() : {},
    addresses,
    timeoutMs,
    retryRoutes: action === "init",
    dryRun,
    coveredByTags,
  });
}

/** fleetrc's `notInFleet` from hosts, with the command `invocation` runs and fleet.json's peers. */
export function notInFleet(
  entries: readonly string[],
  wanted: readonly string[],
  timeoutMs = 30_000,
  { action, version, dryRun = false, setup }: FleetInvocation = {
    action: "status",
    version: "0.0.0",
  },
): Promise<string[]> {
  return notInHosts(places(), entries, wanted, {
    remoteCommand: sshRemoteCommand(action, version, dryRun, setup),
    cached: readCache(),
    timeoutMs,
  });
}

async function runOnHost(
  host: string,
  action: FleetAction,
  remoteCommand: string,
  timeoutMs: number,
  requireTimer = false,
) {
  const tried = await sshRun(places(), host, remoteCommand, timeoutMs);
  if ("error" in tried) return { error: tried.error, reached: false, checked: false };
  const { run } = tried;
  const answered = new RegExp(`^${NOTE} answered\r?$`, "m").test(run.stderr);
  const told = (what: "was" | "now") =>
    run.stderr.match(new RegExp(`^${NOTE} ${what} (\\d+\\.\\d+\\.\\d+[\\w.+-]*)\r?$`, "m"))?.[1];
  const was = told("was");
  const now = told("now");
  // `fleet init`: the host had this manifest and only synced, or has another one.
  const already = new RegExp(`^${NOTE} already\r?$`, "m").test(run.stderr);
  const has = run.stderr.match(new RegExp(`^${NOTE} has (.*?)\r?$`, "m"))?.[1];
  const stderr = run.stderr.replace(new RegExp(`^${NOTE} .*\r?\n?`, "gm"), "");
  if (run.timedOut) {
    const after = `${Math.round(timeoutMs / 1000)} s`;
    if (!answered) return { error: `no answer within ${after}`, reached: false };
    const tail =
      action === "status"
        ? "but sent no report"
        : action === "init" && !already
          ? "but setup did not finish before SSH disconnected and may still be running"
          : "but its run did not finish, so it was stopped";
    return {
      error: `timed out after ${after} (the host answered, ${tail})`,
      reached: true,
      was,
      now,
    };
  }
  const note = run.stdout.match(new RegExp(`^${NOTE} ([\\w-]+)$`, "m"))?.[1];
  if (note !== undefined && Object.hasOwn(HOST_NOTES, note))
    return { note: note as keyof typeof HOST_NOTES, has };
  // sync --json prints the report last, and exits 1 when a source failed; status prints the file.
  // init --json prints its sync's report under "sync", or {"ok": false, "error"} when it stopped.
  const setUp = action === "init" && !already;
  const report = parseReport(run.stdout, setUp, requireTimer);
  if (report !== undefined && "error" in report) return { error: report.error, reached: true };
  // init exits nonzero when its sync, the hooks or the timer failed: the host is not set up.
  if (report !== undefined && setUp && run.code !== 0)
    return {
      report: report.report,
      error: initFailure(report.report, run.code, stderr),
      reached: true,
    };
  if (report !== undefined && report.timerError !== undefined)
    return { report: report.report, error: report.timerError, reached: true };
  if (report !== undefined) return { report: report.report, was, now, already };
  if (run.code !== 0)
    return {
      error: (stderr || run.stdout).trim().split("\n").slice(-3).join(" ") || `exit ${run.code}`,
      reached: answered,
      was,
      now,
    };
  return {
    error: "the host answered with something that is not a fleetrc report",
    reached: true,
  };
}

/** Why an init that printed its report and exited `code` did not set the host up. */
function initFailure(report: unknown, code: number | null, stderr: string): string {
  const why = summarize(report)?.ok === false ? ["its first sync had errors"] : [];
  if (why.length === 0) {
    const said = stderr.trim().split("\n").slice(-2).join(" ");
    if (said) why.push(said);
  }
  return `fleetrc init exited ${code ?? "on a signal"}${why.length > 0 ? ` (${why.join("; ")})` : ""}, so the host is not set up`;
}

/**
 * The fleetrc report a host printed, or undefined when its output holds none. From `init`, the
 * report of the sync it ran, or the error it stopped with.
 */
function parseReport(
  stdout: string,
  init = false,
  requireTimer = false,
): { report: unknown; timerError?: string } | { error: string } | undefined {
  const text = stdout.trim();
  const start = text.indexOf("{");
  if (start < 0) return undefined;
  let raw: unknown;
  try {
    raw = JSON.parse(text.slice(start));
  } catch {
    return undefined;
  }
  if (init && isRecord(raw)) {
    if (raw.ok === false && typeof raw.error === "string") return { error: raw.error };
    if (!summarize(raw.sync)) return undefined;
    const timer = isRecord(raw.timer) ? raw.timer : undefined;
    const timerError =
      typeof timer?.error === "string"
        ? `fleetrc init did not install the timer: ${timer.error}`
        : requireTimer && !timer
          ? "fleetrc init did not report installing the requested timer"
          : undefined;
    return { report: raw.sync, timerError };
  }
  return summarize(raw) ? { report: raw } : undefined;
}

/**
 * Runs an action on every host in parallel; unreachable hosts fall back to their cached last run.
 * A dry run of `sync` runs `sync --dry-run` on each host, and its reports are not cached as runs.
 */
export async function fleet(
  hosts: readonly (string | FleetTarget)[],
  action: FleetAction,
  version: string,
  timeoutMs = 30_000,
  { dryRun = false, setup }: { dryRun?: boolean; setup?: InitSetup } = {},
): Promise<HostResult[]> {
  const cache = readCache();
  const remoteCommand = sshRemoteCommand(action, version, dryRun, setup);
  const requireTimer = setup?.flags.includes("--timer");
  const results = await Promise.all(
    hosts.map(async (target): Promise<HostResult> => {
      const {
        host,
        via,
        offline,
        error,
        cacheKey = host,
        endpoint,
        initRetryRoute,
        refreshPeer,
      } = typeof target === "string" ? { host: target } : target;
      const lastRun = cache[cacheKey]?.run;
      const from = via ? { via } : {};
      // A tag Tailscale could not expand.
      if (error !== undefined)
        return { host, ...from, reachable: false, checked: false, error, behind: [] };
      if (offline)
        return {
          host,
          ...from,
          reachable: false,
          checked: true,
          lastRun,
          error: "offline in Tailscale",
          behind: [],
        };
      let verifiedRefresh = refreshPeer;
      let answer = await runOnHost(host, action, remoteCommand, timeoutMs, requireTimer);
      if (
        "note" in answer &&
        answer.note === "other-manifest" &&
        setup &&
        answer.has &&
        setup.same(answer.has)
      ) {
        const retryCommand = sshRemoteCommand("init", version, false, {
          ...setup,
          expectedConfig: answer.has,
        });
        if (initRetryRoute || refreshPeer) {
          const { endpoint: retryEndpoint, route: retryRoute } = await sshRoute(
            places(),
            host,
            retryCommand,
            timeoutMs,
            Math.min(750, timeoutMs),
          );
          if (initRetryRoute && (!retryRoute || retryRoute !== initRetryRoute.key))
            return {
              host,
              ...from,
              reachable: true,
              checked: true,
              lastRun,
              error: "could not verify an unchanged SSH route to the Tailscale peer for the retry",
              behind: [],
            };
          if (retryEndpoint !== refreshPeer?.endpoint) verifiedRefresh = undefined;
        }
        answer = await runOnHost(host, "init", retryCommand, timeoutMs, requireTimer);
      }
      const already = "already" in answer && answer.already === true;
      if ("note" in answer && answer.note === "other-manifest" && setup && answer.has) {
        return {
          host,
          ...from,
          reachable: true,
          checked: true,
          lastRun,
          error: `it has the manifest ${answer.has}; pass --force to set it up with ${setup.spec}`,
          behind: [],
        };
      }
      // The host answered, but has no report to give.
      if ("note" in answer && answer.note) {
        const note = HOST_NOTES[answer.note];
        return {
          host,
          ...from,
          reachable: true,
          checked: true,
          lastRun,
          ...(note ? { error: note } : {}),
          behind: [],
        };
      }
      const run = "report" in answer ? summarize(answer.report) : undefined;
      if (run && !dryRun) {
        if (cacheKey !== host) {
          const previous = cache[cacheKey];
          const stableEndpoint = stableCacheKey(cacheKey) ? endpoint : undefined;
          const known =
            stableEndpoint && previous?.endpoint === stableEndpoint ? previous.destinations : [];
          const destinations = stableEndpoint ? [...new Set([host, ...(known ?? [])])] : undefined;
          cache[cacheKey] = { run, destinations, endpoint: stableEndpoint };
        } else {
          cache[host] = { run };
          if (verifiedRefresh) {
            const { key, endpoint, taggedHost } = verifiedRefresh;
            const previous = cache[key];
            const known = previous?.destinations?.includes(host) || taggedHost;
            if (known && (!previous || previous.endpoint === endpoint)) {
              const destinations = new Set(previous?.destinations);
              destinations.add(host);
              if (taggedHost) destinations.add(taggedHost);
              const latest =
                !previous || Date.parse(run.finishedAt) > Date.parse(previous.run.finishedAt)
                  ? run
                  : previous.run;
              cache[key] = {
                run: latest,
                destinations: [...destinations],
                endpoint,
              };
            }
          }
        }
      }
      const before = lastRun?.fleetrc;
      // What the host runs once the upgrade went in, told before its sync, which may still fail.
      const to = ("now" in answer ? answer.now : undefined) || run?.fleetrc;
      const upgrade =
        action === "upgrade" && to
          ? {
              upgrade: {
                from: ("was" in answer ? answer.was : undefined) || before || undefined,
                to,
              },
            }
          : {};
      if (run && "error" in answer) {
        return {
          host,
          ...from,
          reachable: true,
          checked: true,
          lastRun: run,
          error: answer.error,
          behind: [],
        };
      }
      if (run) {
        return {
          host,
          ...from,
          reachable: true,
          checked: true,
          lastRun: run,
          ...upgrade,
          ...(action === "init" && run.ok ? { setup: already ? "already set up" : "set up" } : {}),
          behind: [],
        };
      }
      return {
        host,
        ...from,
        reachable: answer.reached ?? false,
        checked: answer.checked ?? true,
        lastRun,
        ...upgrade,
        error: answer.error ?? "no report",
        behind: [],
      };
    }),
  );
  if (!dryRun)
    writeJson(
      paths.fleet(),
      Object.fromEntries(
        Object.entries(cache).map(([key, { run, ...identity }]) => [key, { ...run, ...identity }]),
      ),
    );
  markBehind(results);
  return results;
}

function heldSource(run: NonNullable<HostResult["lastRun"]>, source: string): boolean {
  const status = run.sourceStatuses?.[source];
  return status === undefined ? run.held.includes(source) : status === "held";
}

/**
 * A host is behind when its last run is over two hours old or a source sits at another commit than
 * on the freshest host that synced that source online. An offline revision can be compared but
 * cannot set the reference. A host holding a source is reported as held instead. Only a host that
 * answered can be said to have never run.
 */
export function markBehind(results: HostResult[], now = Date.now()) {
  const runs = results
    .flatMap((result) => (result.lastRun ? [result.lastRun] : []))
    .sort((a, b) => (a.finishedAt < b.finishedAt ? 1 : -1));
  const reference = new Map<string, string>();
  for (const run of runs)
    for (const [source, commit] of Object.entries(run.sources)) {
      if (!commit || reference.has(source) || heldSource(run, source)) continue;
      const status = run.sourceStatuses?.[source];
      if (
        status === undefined ||
        status === "installed" ||
        status === "updated" ||
        status === "unchanged"
      )
        reference.set(source, commit);
    }
  for (const result of results) {
    const run = result.lastRun;
    if (!run) {
      if (result.reachable && result.error === undefined) result.behind.push("never ran");
      continue;
    }
    if (now - new Date(run.finishedAt).getTime() > 2 * 60 * 60 * 1000)
      result.behind.push(`last run ${age(run.finishedAt, now)} ago`);
    for (const [source, commit] of reference) {
      const here = run.sources[source];
      if (here && here !== commit && !heldSource(run, source))
        result.behind.push(`${source} at ${here.slice(0, 7)}`);
    }
    if (run.held.length) result.behind.push(`held: ${run.held.join(", ")}`);
  }
}

export function age(iso: string, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.round(seconds / 60)}m`;
  if (seconds < 86400) return `${Math.round(seconds / 3600)}h`;
  return `${Math.round(seconds / 86400)}d`;
}

export function formatFleet(results: readonly HostResult[]): string {
  return results
    .map((result) => {
      // A tag entry Tailscale could not expand.
      if (result.via === result.host) return `${result.host}: not expanded (${result.error})`;
      const run = result.lastRun;
      const last = run
        ? `last run ${age(run.finishedAt)} ago, ${run.skills} skills${run.ok ? "" : ", with errors"}`
        : "no run recorded";
      const state = !result.checked
        ? `not checked (${result.error}); ${last}`
        : !result.reachable
          ? `unreachable (${result.error}); ${last}`
          : result.error
            ? `${result.error}; ${last}`
            : last;
      return `${result.host}${result.via ? ` (${result.via})` : ""}: ${result.upgrade ? `${upgraded(result.upgrade)}; ` : ""}${result.setup ? `${result.setup}; ` : ""}${state}${result.behind.length ? `; behind: ${result.behind.join("; ")}` : ""}`;
    })
    .join("\n");
}

function upgraded({ from, to }: NonNullable<HostResult["upgrade"]>): string {
  if (!from) return `now on ${to}`;
  return from === to ? `already on ${to}` : `${from} → ${to}`;
}
