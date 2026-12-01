// How fleetrc runs the sync engine: the host that loads its manifest (config.json's spec, the
// tailnet policy's, or one passed in), names its agents and their folders, and words its notes.
import type { Places } from "./io/index.ts";
import { agentTargets, formerTargets, replacementTargets } from "./agents.ts";
import { AGENT_KINDS } from "./kinds.ts";
import { LEGACY_MANIFEST_DIR, legacyHookEnv, legacyHookNote, legacyWarning } from "./legacy.ts";
import {
  checkedOutPath,
  DEFAULT_MANIFEST,
  type LoadedManifest,
  loadManifest,
  ManifestError,
  readConfig,
  recordConfiguredFleet,
  remoteManifest,
  sameManifest,
  stagePolicyManifest,
  tailnetManifestSpec,
  writeConfig,
} from "./manifest.ts";
import { cliName } from "./name.ts";
import { places } from "./paths.ts";
import {
  type Report,
  type State,
  sync,
  type SyncHost,
  type SyncOptions as EngineOptions,
} from "./sync/index.ts";
import { scheduleDrift } from "./timer.ts";
import { version } from "./version.ts";

export interface SyncOptions extends EngineOptions {
  /** Manifest spec, instead of the one in config.json. */
  manifest?: string;
  /** An already loaded manifest (init plans with one that is not on disk yet). */
  loaded?: LoadedManifest;
  /** Leave out the note about a timer whose schedule the manifest changed (init installs it next). */
  skipTimerCheck?: boolean;
}

/**
 * A note, once for each new schedule, when the manifest's `timer` differs from the one the installed
 * timer runs on. The sync does not install it again: it may be the timer's own run, and launchd
 * stops a job's running process when the job is replaced. `doctor` and `status` say it every time.
 */
function timerDrift(timer: { cron: string; timeZone?: string }, state: State): string | undefined {
  const drift = scheduleDrift(timer);
  if (!drift) {
    delete state.timerNotice;
    return undefined;
  }
  const key = `${timer.cron} ${timer.timeZone ?? "local"}`;
  if (state.timerNotice === key) return undefined;
  state.timerNotice = key;
  return drift;
}

/** The manifest spec a command reads: `override`, or the one config.json names. */
export function manifestSpec(
  places: Places,
  override?: string,
  command: string = places.program,
): string {
  if (override) return override;
  const config = readConfig();
  if (!config) throw new ManifestError(`no manifest yet: run \`${command} init <manifest>\` first`);
  return config.manifest;
}

/**
 * `spec`, or on a machine that took its manifest from the tailnet, the one the tailnet policy names
 * now. When Tailscale can't say, use the saved spec.
 */
async function followTailnet(
  spec: string,
  warnings: string[],
): Promise<{ spec: string; legacyPath?: string }> {
  if (readConfig()?.tailscale !== true) return { spec };
  const found = await tailnetManifestSpec();
  if ("error" in found) {
    warnings.push(`kept the manifest ${spec}: ${found.error}`);
    return { spec };
  }
  // The policy names a repository alone, and this machine reads its manifest from the old name's
  // default place: that is the same manifest, not a new one, until the repository moves it.
  if (found.defaultPath) {
    const legacyPath = `${LEGACY_MANIFEST_DIR}/manifest.json`;
    const legacy = `${found.spec.slice(0, -DEFAULT_MANIFEST.length)}${legacyPath}`;
    if (sameManifest(legacy, spec)) return { spec: found.spec, legacyPath };
  }
  return { spec: found.spec };
}

/**
 * The host a sync of fleetrc's manifest runs with; `loaded` is the manifest once it loaded, `spec`
 * the spec it loaded from.
 */
export function manifestHost(
  where: Places,
  options: Pick<SyncOptions, "manifest" | "loaded" | "skipTimerCheck"> = {},
): SyncHost & { loaded?: LoadedManifest; spec?: string } {
  const host: SyncHost & { loaded?: LoadedManifest; spec?: string } = {
    async load({ offline, dryRun, cacheRoot, only, warnings, signal }) {
      // A remote manifest's file is a cache copy (a scratch one in a dry run), so reports name its spec.
      const savedSpec =
        options.loaded?.root.file ?? manifestSpec(where, options.manifest, host.command);
      const policy =
        options.loaded || options.manifest || offline
          ? { spec: savedSpec }
          : await followTailnet(savedSpec, warnings);
      const candidate =
        policy.spec !== savedSpec && !dryRun
          ? await stagePolicyManifest(policy.spec, savedSpec)
          : undefined;
      let loaded =
        options.loaded ??
        candidate?.loaded ??
        (await loadManifest(policy.spec, {
          offline,
          readOnly: dryRun && offline,
          ...(cacheRoot === undefined ? {} : { cacheRoot }),
        }));
      // The repository has no manifest at the new default place yet, so the policy's spec loaded the
      // one this machine already reads. Keep the saved spec, and read it through its own checkout,
      // which is the one later offline syncs and one-off `--manifest` reads use.
      const unmoved =
        policy.legacyPath !== undefined &&
        checkedOutPath(DEFAULT_MANIFEST, loaded.root.file) === policy.legacyPath;
      if (unmoved && candidate) loaded = await loadManifest(savedSpec);
      signal.throwIfAborted();
      if (only && !loaded.sources.some((source) => source.id === only))
        throw new ManifestError(`no source "${only}" in the manifest`);
      const spec = unmoved ? savedSpec : policy.spec;
      if (spec !== savedSpec) {
        candidate?.accept();
        if (candidate) writeConfig({ manifest: spec });
        warnings.push(`the tailnet policy now names the manifest ${spec}, not ${savedSpec}`);
      }
      host.loaded = loaded;
      host.spec = spec;
      return { plan: loaded, name: remoteManifest(spec) ? spec : loaded.root.file };
    },
    targets: agentTargets,
    formerTargets,
    replacementTargets,
    kinds: AGENT_KINDS,
    notes(_plan, state) {
      if (options.skipTimerCheck || !host.loaded) return [];
      const drift = timerDrift(host.loaded.root.timer, state);
      return drift ? [drift] : [];
    },
    hookEnv(hook, changed) {
      const note = legacyHookNote(hook.name, hook.run);
      if (note) legacyWarning(note);
      // The old name's, for one release.
      return legacyHookEnv(hook.name, changed);
    },
    async beforeReport(_plan, signal) {
      if (host.loaded && host.spec !== undefined)
        await recordConfiguredFleet(
          host.spec,
          host.loaded.root.file,
          host.loaded.root.fleet,
          signal,
        );
    },
    legacyVersionKey: where.program,
    command: cliName(),
    version,
  };
  return host;
}

/**
 * Syncs fleetrc's manifest and records the fleet it names, for programs that run on its hosts
 * without reading the manifest. Only the configured manifest's fleet is recorded, not the fleet of a
 * one-off `--manifest`.
 */
export async function syncManifest(options: SyncOptions = {}): Promise<Report> {
  const { manifest, loaded, skipTimerCheck, ...engine } = options;
  const where = places();
  const host = manifestHost(where, { manifest, loaded, skipTimerCheck });
  return sync(where, host, engine);
}
