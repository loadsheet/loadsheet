import { existsSync, realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  expandPath,
  fetchClone,
  gitUrl,
  hasCachedClone,
  inside,
  isRecord,
  placePaths,
  type Places,
  readJson,
  readJsonOrNothing,
  sha256,
  splitRepoPath,
} from "../io/index.ts";
import { fleetEntryProblem } from "./names.ts";

function manifestLocation(
  spec: string,
  defaultFile: string,
): { local: string } | { repo: string; path: string; ref?: string } {
  const local = expandPath(spec);
  if (existsSync(local))
    return existsSync(join(local, "HEAD")) &&
      existsSync(join(local, "objects")) &&
      existsSync(join(local, "refs"))
      ? { repo: local, path: defaultFile }
      : { local };
  const split = splitRepoPath(spec);
  if (split) {
    const repo = expandPath(split.repo);
    return { ...split, repo: existsSync(repo) ? repo : split.repo };
  }
  const page = spec.match(
    /^(https?:\/\/(?:www\.)?github\.com\/[^/?#]+\/[^/?#]+?|https?:\/\/gitlab\.com\/(?:[^/?#]+\/)+?[^/?#]+?)(?:\/(?:-\/)?(blob|tree)\/([^/?#]+)(?:\/([^?#]*?))?)?\/?(?:[?#].*)?$/,
  );
  if (page) {
    const [, repo, kind, ref, path] = page;
    return {
      repo: repo!.replace(/^http:/, "https:").replace("://www.", "://"),
      ...(ref ? { ref: decodeURIComponent(ref) } : {}),
      path: path
        ? kind === "blob"
          ? decodeURIComponent(path)
          : `${decodeURIComponent(path)}/${defaultFile}`
        : defaultFile,
    };
  }
  return /^(github|gitlab):|^[\w-][\w.-]*\/[\w.-]+$|\.git\/?$/.test(spec) && !spec.endsWith(".json")
    ? { repo: spec, path: defaultFile }
    : { local };
}

function cacheRoute(cache: string, repo: string, path: string, ref?: string) {
  const url = gitUrl(repo);
  const alternate = /^https:\/\/(github|gitlab)\.com\/(?:[\w.-]+\/)+[\w.-]+$/.test(url)
    ? url.endsWith(".git")
      ? url.slice(0, -4)
      : `${url}.git`
    : undefined;
  const urls = alternate ? [url, alternate] : [url];
  const policy = urls.map((candidate) => {
    const root = join(
      cache,
      "tailnet-manifests",
      sha256(JSON.stringify([candidate, path, ref])).slice(0, 32),
    );
    return { root, marker: readJsonOrNothing(join(root, "validated.json")) };
  });
  const active =
    policy.find(({ marker }) => isRecord(marker) && marker.preferred === true) ??
    policy.find(({ marker }) => isRecord(marker));
  const shared = join(cache, "manifests");
  if (active && isRecord(active.marker)) {
    const { root, marker } = active;
    const slotRoot = (slot: unknown) =>
      slot === "a" || slot === "b"
        ? join(root, slot)
        : slot === "flat"
          ? root
          : slot === "shared"
            ? shared
            : undefined;
    const slots = isRecord(marker.slots) ? marker.slots : undefined;
    for (const candidate of urls) {
      const selected = slotRoot(slots?.[sha256(`${candidate}#${ref ?? ""}`)]);
      if (selected) return { url, root: selected, cacheUrl: candidate };
    }
    const selected = slotRoot(
      slots?.["*"] ?? marker.slot ?? (typeof marker.spec === "string" ? "flat" : undefined),
    );
    if (selected)
      return {
        url,
        root: selected,
        cacheUrl: urls.find((candidate) => hasCachedClone(candidate, ref, selected)) ?? url,
      };
  }
  return { url, root: shared, cacheUrl: url };
}

/** Compatibility for a configured writer that has not yet published a host record. No fetches. */
export async function configuredManifestHosts(
  places: Places,
  defaults: readonly [string, ...string[]],
): Promise<string[] | undefined> {
  const paths = placePaths(places);
  const config = readJson(paths.config());
  if (config === undefined) return undefined;
  if (!isRecord(config) || typeof config.manifest !== "string")
    throw new Error("fleet config needs a manifest path");
  const location = manifestLocation(config.manifest, defaults[0]);
  const from = (dir: string, candidates: readonly string[]) =>
    candidates.map((path) => join(dir, path)).find((path) => existsSync(path));
  let file: string | undefined;
  if ("local" in location) {
    file = statSync(location.local, { throwIfNoEntry: false })?.isDirectory()
      ? from(location.local, defaults)
      : location.local;
  } else {
    const route = cacheRoute(paths.cache(), location.repo, location.path, location.ref);
    const clone = await fetchClone(places, route.url, location.ref, route.root, {
      offline: true,
      readOnly: true,
      cacheUrl: route.cacheUrl,
    });
    file = from(
      clone.dir,
      defaults.includes(location.path) ? [location.path, ...defaults] : [location.path],
    );
    if (file && !inside(realpathSync(clone.dir), realpathSync(file)))
      throw new Error("the configured manifest is outside its checkout");
  }
  const manifest = file === undefined ? undefined : readJson(file);
  if (!isRecord(manifest)) throw new Error("cannot read the configured fleet manifest");
  if (manifest.fleet === undefined) return [];
  if (
    !Array.isArray(manifest.fleet) ||
    !manifest.fleet.every(
      (host): host is string =>
        typeof host === "string" && (!host.trim() || !fleetEntryProblem(host)),
    )
  )
    throw new Error("the configured manifest has invalid fleet entries");
  return manifest.fleet;
}
