// Where fleetrc writes a change to the manifest: the root file, or a working clone of the repository
// it comes from, and the forks edits that `fork` and `merge` hand the engine.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { gitUrl, isRecord, type Places, repoKey, UserError } from "./io/index.ts";
import {
  checkedOutPath,
  defaultSourceId,
  editManifest,
  type LoadedManifest,
  remoteManifest,
} from "./manifest.ts";
import type { ForkChange, PlanEdit } from "./sync/index.ts";

/** The file a command changes: the root manifest, or a working clone of the repository it is in. */
export interface ManifestTarget {
  file: string;
  /** The file is in a working clone: the change reaches this machine once it is pushed. */
  push: boolean;
}

/**
 * The file `add`, `remove`, `fleet add`, `fork` and `merge` change. A manifest kept in a git
 * repository is read from a cached copy that the next fetch resets, so it is changed only in a
 * working clone of that repository (a source with a `path`); the change then reaches this machine
 * once it is pushed. Without such a clone the command stops and says what to change upstream.
 */
export function manifestToEdit(
  places: Places,
  loaded: LoadedManifest,
  spec: string,
  change: string,
): ManifestTarget {
  const remote = remoteManifest(spec);
  if (!remote) return { file: loaded.root.file, push: false };
  // The file the manifest was read from, which may be the old name's default (legacy.ts).
  const path = checkedOutPath(remote.path, loaded.root.file);
  const key = repoKey(remote.repo);
  for (const source of loaded.root.sources)
    if (source.kind === "clone" && repoKey(source.git) === key) {
      const file = join(source.path, path);
      if (existsSync(file)) return { file, push: true };
    }
  throw new UserError(
    `the manifest is a copy of the repository ${gitUrl(remote.repo)}, which the next sync fetches again, so ${places.program} does not change it. ${change} in ${path} there and push it, or clone it as a source with a "path" to let ${places.program} edit the clone.`,
  );
}

/**
 * The `editForks` that `fork` and `merge` take: each change goes to the file `manifestToEdit`
 * picks, which throws, before any file moves, when there is none to change.
 */
export function manifestForkEdits(
  places: Places,
  loaded: LoadedManifest,
  spec: string,
): (change: ForkChange) => PlanEdit {
  return (change) => {
    let upstream: string;
    let edit: (raw: Record<string, unknown>) => void;
    if ("key" in change) {
      const { key, base } = change;
      upstream = `Set "base" of "forks"."${key}" to "${base}"`;
      edit = (raw) => {
        const entry = isRecord(raw.forks) ? raw.forks[key] : undefined;
        if (isRecord(entry)) entry.base = base;
      };
    } else {
      const { name, fork, exclude } = change;
      upstream = `Add ${JSON.stringify({ [name]: fork })} to "forks"${exclude !== undefined ? ` and "${name}" to "exclude" of the source "${exclude}"` : ""}`;
      edit = (raw) => {
        raw.forks = { ...(isRecord(raw.forks) ? raw.forks : {}), [name]: fork };
        if (exclude !== undefined && Array.isArray(raw.sources)) {
          const entry = raw.sources.find(
            (candidate: unknown) =>
              isRecord(candidate) && (candidate.id ?? defaultSourceId(candidate)) === exclude,
          );
          if (isRecord(entry)) {
            const excluded = Array.isArray(entry.exclude) ? entry.exclude : [];
            entry.exclude = [...new Set([...excluded, name])];
          }
        }
      };
    }
    const target = manifestToEdit(places, loaded, spec, upstream);
    return {
      ...target,
      check: () => editManifest(target.file, edit, { dryRun: true }),
      save: () => editManifest(target.file, edit),
    };
  };
}
