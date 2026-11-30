import { join } from "node:path";
import {
  installedStateDir,
  isRecord,
  type Places,
  placePaths,
  readJsonOrNothing,
  standardPlaces,
} from "./io/index.ts";
import { AGENT_KINDS } from "./kinds.ts";

export const claudeHome = AGENT_KINDS["claude-code"]!.home;

/** The name fleetrc's folders, records, git refs and environment variables carry. */
const PROGRAM = "fleetrc";

/** Folders read in place of this install's for the rest of the run; see `readPlacesFrom`. */
let override: Places | undefined;

/**
 * Reads the folders of `from` for the rest of this run: a dry run of the move from the old name
 * (migrate.ts), which writes nothing, still shows what a sync there would do.
 */
export function readPlacesFrom(from: Places) {
  override = Object.freeze({ ...from });
}

/** fleetrc's places on this machine now, which the io functions are given. */
export const places = (): Places =>
  override ??
  Object.freeze({ ...standardPlaces(PROGRAM, installedStateDir()), legacyHookMark: PROGRAM });

/** Where `config.json` lives: XDG config, else %APPDATA% on Windows, else ~/.config. */
export const configDir = (): string => places().config;

/**
 * Per-machine state: explicit XDG state, existing Windows state or the installed copy, then the
 * platform default. The Windows installed choice stays fixed for the invocation.
 */
export const stateDir = (): string => places().state;

export const paths = placePaths(places);

/** The variables that place fleetrc's config and state folders (io/places.ts). */
const PLACES = ["XDG_CONFIG_HOME", "XDG_STATE_HOME", "APPDATA", "LOCALAPPDATA"] as const;

/**
 * Where fleetrc was installed, for an agent whose environment lacks the installing shell's
 * XDG_CONFIG_HOME or XDG_STATE_HOME. Hooks and the launcher run the installed copy, `<state>/app/cli.mjs`, so
 * its own path names the state folder; the hook-env.json `hook install` saved there has the
 * variables that place the config and state folders, which this process takes before it looks.
 * Run from anywhere else (npx, a checkout), it keeps its own environment.
 */
export function adoptInstalledPlaces() {
  const installed = installedStateDir();
  if (!installed) return;
  const saved = readJsonOrNothing(join(installed, "hook-env.json"));
  if (!isRecord(saved)) return;
  for (const key of PLACES)
    if (typeof saved[key] === "string") process.env[key] = saved[key];
    else delete process.env[key];
}
