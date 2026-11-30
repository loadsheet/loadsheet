// Where a program built on these primitives keeps its files. Nothing here knows one program: each
// passes its own `Places` to the functions that write beside the user's files or read its folders.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { xdgDir } from "./home.ts";

/**
 * A program's folders and the name it writes under. `program` names its scratch files, records,
 * git refs and environment variables (`.<program>-manifest.json`, `refs/<program>/`,
 * `<PROGRAM>_*`), and the messages that say who did something. `formerProgram` is a name it had
 * before, whose records are read where its own are missing; a program sets it only while it still
 * reads the old name's folders, such as a dry run of the move from it.
 */
export interface Places {
  readonly program: string;
  /** Per-machine state: what it installed, its caches, locks and logs. */
  readonly state: string;
  /** Per-user config: where `config.json` lives. */
  readonly config: string;
  readonly formerProgram?: string;
  /** Keep an existing hook ownership key instead of using the default namespaced key. */
  readonly legacyHookMark?: string;
}

/** The environment variable `name` of the program: `<PROGRAM>_<name>`. */
export const envName = (places: Places, name: string) =>
  `${places.program.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_${name}`;

/**
 * The state folder of the copy that runs, when it runs installed as `<state>/app/cli.mjs`: hooks
 * and launchers run that copy, so its own path names the state folder.
 */
export function installedStateDir(): string | undefined {
  const script = process.argv[1];
  if (script && basename(script) === "cli.mjs" && basename(dirname(script)) === "app")
    return dirname(dirname(script));
}

/** Where config.json lives: XDG config, else %APPDATA% on Windows, else ~/.config. */
function standardConfig(program: string): string {
  const xdg = xdgDir("XDG_CONFIG_HOME");
  if (xdg) return join(xdg, program);
  if (process.platform === "win32" && process.env.APPDATA)
    return join(process.env.APPDATA, program);
  return join(homedir(), ".config", program);
}

/** The Windows choice between the existing state and the installed copy's, fixed per process. */
const windowsInstalledState = new Map<string, string>();

/**
 * Per-machine state: explicit XDG state, existing Windows state or the installed copy, then the
 * platform default. The Windows installed choice stays fixed for the invocation.
 */
function standardState(program: string, installed?: string): string {
  const xdg = xdgDir("XDG_STATE_HOME");
  if (xdg) return join(xdg, program);
  const appData = process.platform === "win32" && process.env.LOCALAPPDATA;
  if (appData) {
    const local = join(appData, program);
    if (!installed || installed === local) return local;
    const key = `${local}\0${installed}`;
    let chosen = windowsInstalledState.get(key);
    if (chosen === undefined) {
      chosen = existsSync(join(local, "state.json")) ? local : installed;
      windowsInstalledState.set(key, chosen);
    }
    return chosen;
  }
  return installed ?? join(homedir(), ".local", "state", program);
}

/** Resolve a program's folders from the environment, with an opt-in fallback to its installed state. */
export function standardPlaces(program: string, installedState?: string): Places {
  return Object.freeze({
    program,
    state: standardState(program, installedState),
    config: standardConfig(program),
  });
}

/** The files in a program's folders; `source` is its places, or how to read them each time. */
export function placePaths(source: Places | (() => Places)) {
  const get = typeof source === "function" ? source : () => source;
  const state = () => get().state;
  return {
    config: () => join(get().config, "config.json"),
    state: () => join(state(), "state.json"),
    mergeRecovery: () => join(state(), "merge-recovery"),
    lastRun: () => join(state(), "last-run.json"),
    initPending: () => join(state(), "init-pending"),
    fleet: () => join(state(), "fleet.json"),
    /** The hosts of the last fleet a sync or a fleet edit saw (hosts/record.ts). */
    hosts: () => join(state(), "hosts.json"),
    /** Claude Code sessions, one record each. */
    sessions: () => join(state(), "sessions"),
    lock: () => join(state(), "sync.lock"),
    store: (source: string) => join(state(), "store", source),
    cache: () => join(state(), "cache"),
    backup: () => join(state(), "backup"),
    app: () => join(state(), "app"),
    bin: () => join(state(), "bin"),
    logs: () => join(state(), "logs"),
    /** When a session hook last started a sync, or found one running. */
    hookAttempt: () => join(state(), "hook-attempt"),
    /** When an agent's hook last ran, within the hour. */
    hookRan: (agent: string) => join(state(), `hook-ran-${agent}`),
    /** The environment a sync started by a session hook runs with. */
    hookEnv: () => join(state(), "hook-env.json"),
  };
}
