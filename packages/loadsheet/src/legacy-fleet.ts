import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { fleetEntryProblem, type standardPlaces } from "fleethosts";

const defaultFile = ".fleetrc/manifest.json";
const legacyDefaultFile = ".skillfleet/manifest.json";
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function readJson(path: string): unknown {
  if (!existsSync(path)) return undefined;
  const text = readFileSync(path, "utf8").replace(/^\uFEFF/u, "");
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${path} is not valid JSON`);
  }
}

function cacheMarker(path: string): Record<string, unknown> | undefined {
  try {
    const marker = readJson(path);
    return isRecord(marker) ? marker : undefined;
  } catch {
    return undefined;
  }
}

const expandPath = (path: string) =>
  path === "~" ? homedir() : /^~[/\\]/u.test(path) ? join(homedir(), path.slice(2)) : resolve(path);

function manifestLocation(
  spec: string,
): { local: string } | { repo: string; path: string; ref?: string } {
  const local = expandPath(spec);
  if (existsSync(local))
    return ["HEAD", "objects", "refs"].every((part) => existsSync(join(local, part)))
      ? { repo: local, path: defaultFile }
      : { local };
  const scheme = spec.indexOf("://");
  const split = spec.indexOf("//", scheme < 0 ? 0 : scheme + 3);
  if (split >= 0) {
    const repo = spec.slice(0, split);
    const localRepo = expandPath(repo);
    return { repo: existsSync(localRepo) ? localRepo : repo, path: spec.slice(split + 2) };
  }
  const page = spec.match(
    /^(https?:\/\/(?:www\.)?github\.com\/[^/?#]+\/[^/?#]+?|https?:\/\/gitlab\.com\/(?:[^/?#]+\/)+?[^/?#]+?)(?:\/(?:-\/)?(blob|tree)\/([^/?#]+)(?:\/([^?#]*?))?)?\/?(?:[?#].*)?$/u,
  );
  if (page) {
    const [, repo, kind, ref, path] = page;
    return {
      repo: repo!.replace(/^http:/u, "https:").replace("://www.", "://"),
      ...(ref ? { ref: decodeURIComponent(ref) } : {}),
      path: path
        ? kind === "blob"
          ? decodeURIComponent(path)
          : `${decodeURIComponent(path)}/${defaultFile}`
        : defaultFile,
    };
  }
  return /^(github|gitlab):|^[\w-][\w.-]*\/[\w.-]+$|\.git\/?$/u.test(spec) &&
    !spec.endsWith(".json")
    ? { repo: spec, path: defaultFile }
    : { local };
}

function gitUrl(spec: string): string {
  const github = spec.match(/^(?:github:)?([\w.-]+)\/([\w.-]+?)(?:\.git)?$/u);
  if (github && !spec.startsWith(".")) return `https://github.com/${github[1]}/${github[2]}.git`;
  const gitlab = spec.match(/^gitlab:(.+?)(?:\.git)?$/u);
  return gitlab ? `https://gitlab.com/${gitlab[1]}.git` : spec;
}

function manifestFile(root: string, path: string): string | undefined {
  const alternate =
    path === defaultFile ? legacyDefaultFile : path === legacyDefaultFile ? defaultFile : undefined;
  return (alternate ? [path, alternate] : [path])
    .map((candidate) => join(root, candidate))
    .find((candidate) => existsSync(candidate));
}

function cachedManifest(
  cache: string,
  repo: string,
  path: string,
  ref?: string,
): string | undefined {
  const url = gitUrl(repo);
  const urls = /^https:\/\/(github|gitlab)\.com\/(?:[\w.-]+\/)+[\w.-]+$/u.test(url)
    ? [url, url.endsWith(".git") ? url.slice(0, -4) : `${url}.git`]
    : [url];
  const shared = join(cache, "manifests");
  const policy = urls.map((candidate) => {
    const root = join(
      cache,
      "tailnet-manifests",
      hash(JSON.stringify([candidate, path, ref])).slice(0, 32),
    );
    return { root, marker: cacheMarker(join(root, "validated.json")) };
  });
  const active =
    policy.find(({ marker }) => marker?.preferred === true) ??
    policy.find(({ marker }) => marker !== undefined);
  const keyOf = (candidate: string) => hash(`${candidate}#${ref ?? ""}`);
  const markedTree = (root: string, candidate: string) => {
    const key = keyOf(candidate).slice(0, 16);
    const marker = cacheMarker(join(root, `${key}.json`));
    const tree = join(root, key);
    return typeof marker?.commit === "string" &&
      Array.isArray(marker.collisions) &&
      existsSync(tree)
      ? tree
      : undefined;
  };
  const firstTree = (root: string) =>
    urls
      .map((candidate) => markedTree(root, candidate))
      .find((candidate) => candidate !== undefined);
  const slotRoot = (slot: unknown) =>
    slot === "a" || slot === "b"
      ? join(active!.root, slot)
      : slot === "flat"
        ? active!.root
        : slot === "shared"
          ? shared
          : undefined;
  let tree: string | undefined;
  if (active?.marker) {
    const { marker } = active;
    const slots = isRecord(marker.slots) ? marker.slots : undefined;
    const routed = urls.flatMap((candidate) => {
      const root = slotRoot(slots?.[keyOf(candidate)]);
      return root === undefined ? [] : [{ root, candidate }];
    })[0];
    if (routed) tree = markedTree(routed.root, routed.candidate);
    else {
      const root = slotRoot(
        slots?.["*"] ?? marker.slot ?? (typeof marker.spec === "string" ? "flat" : undefined),
      );
      tree = firstTree(root ?? shared);
    }
  } else tree = firstTree(shared);
  if (tree === undefined)
    throw new Error("the configured fleet manifest has no cached checkout; run fleetrc sync");
  const file = manifestFile(tree, path);
  if (file === undefined) return undefined;
  const rel = relative(realpathSync(tree), realpathSync(file));
  if (rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel))
    throw new Error("the configured manifest is outside its checkout");
  return file;
}

/** Compatibility with fleetrc versions that sync the configured manifest but write no host record. */
export function legacyFleetHosts(places: ReturnType<typeof standardPlaces>): string[] | undefined {
  const config = readJson(join(places.config, "config.json"));
  if (config === undefined) return undefined;
  if (!isRecord(config) || typeof config.manifest !== "string")
    throw new Error("fleet config needs a manifest path");
  const location = manifestLocation(config.manifest);
  const file =
    "local" in location
      ? statSync(location.local, { throwIfNoEntry: false })?.isDirectory()
        ? manifestFile(location.local, defaultFile)
        : location.local
      : cachedManifest(join(places.state, "cache"), location.repo, location.path, location.ref);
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
