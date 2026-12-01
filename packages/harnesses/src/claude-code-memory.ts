// Claude Code's auto memory: `<config>/projects/<project>/memory/`, a MEMORY.md index that loads at
// the start of every session in that project, and one file per memory, read on demand. Claude Code
// names `<project>` after the git repository's root, so every worktree and subfolder of a repository
// shares one folder; outside a repository, after the folder the session started in. Each folder's
// index is one Item, with counts only: no memory's text or file name leaves this file.
import type { Files, Place } from "@loadsheet/kit";
import { sha256 } from "@loadsheet/kit";
import { normalPath } from "./path.ts";
import {
  DATED_STATE,
  MAX_FILE_BYTES,
  MEMORY_ARCHIVABLE_FRONTMATTER,
  MEMORY_FRONTMATTER,
  MEMORY_FRONTMATTER_START,
  STALE_MEMORY_DAYS,
  type Item,
  type MemoryStats,
} from "@loadsheet/schema";

/** How Claude Code names a project's folder under `projects/`: each character but a letter or digit becomes `-`. */
export const claudeProjectFolder = (path: string) => path.replace(/[^A-Za-z0-9]/gu, "-");

const DATED = new RegExp(DATED_STATE, "u");
const FRONTMATTER_START = new RegExp(MEMORY_FRONTMATTER_START, "u");
const FRONTMATTER = new RegExp(MEMORY_FRONTMATTER, "u");
const ARCHIVABLE_FRONTMATTER = new RegExp(MEMORY_ARCHIVABLE_FRONTMATTER, "iu");

/** The most of MEMORY.md a session loads, as Claude Code documents it: the first 200 lines or 25KB. */
const LOADED_LINES = 200;
const LOADED_BYTES = 25 * 1024;

const bytesOf = (text: string) => new TextEncoder().encode(text).length;

/** Lines as `wc -l` counts them: newline characters. */
const linesOf = (text: string) => text.split("\n").length - 1;

/** The characters of MEMORY.md a session loads. */
const loadedChars = (text: string) => {
  let loaded = text.split("\n").slice(0, LOADED_LINES).join("\n");
  if (linesOf(text) >= LOADED_LINES) loaded += "\n";
  while (bytesOf(loaded) > LOADED_BYTES) loaded = loaded.slice(0, -256);
  return loaded.length;
};

/** Whether a note looks like dated state rather than durable guidance. */
export const looksDated = (text: string) => {
  const frontmatter = FRONTMATTER.exec(text);
  if (!frontmatter) return !FRONTMATTER_START.test(text) && DATED.test(text);
  return (
    ARCHIVABLE_FRONTMATTER.test(frontmatter[1]!) && DATED.test(text.slice(frontmatter[0].length))
  );
};

const MEMORY = /^(.*)\/projects\/([^/]+)\/memory\/(.+)$/su;

/** A home folder's own name, as Claude Code spells it in a folder name when no home is known. */
const SOME_HOME =
  /^(?:-+(?:home-+|users-+|var-+home-+|root(?:-|$))|[a-z]--+(?:users|documents-and-settings)-+)/iu;

/**
 * The name of a project's memory: its folder, with the part that spells the home directory written
 * `~`, so neither a name nor a path holds the home's own path. The folder of the home itself is `~`.
 * A Windows home (`C:\Users\jo`, folder `C--Users-jo`) matches in any letter case, as Windows
 * paths do. Copied or unknown homes get a separate opaque name rather than reusing a local alias.
 */
const homeAlias = (folder: string, place: Place | undefined) => {
  const home = place ? normalPath(place.home.replaceAll("\\", "/")) : "";
  if (!home || home === "/" || /^[A-Za-z]:\/?$/u.test(home)) return undefined;
  const prefix = claudeProjectFolder(home);
  const windows = /^[A-Za-z]:/u.test(home);
  const at = windows ? folder.toLowerCase() : folder;
  const base = windows ? prefix.toLowerCase() : prefix;
  if (at === base || at.startsWith(`${base}-`)) return `~${folder.slice(prefix.length)}`;
  return undefined;
};

/** A name loadsheet puts in an id: the folder's characters as Claude Code writes them, or `~` before them. */
const MEMORY_NAME = /^~?[A-Za-z0-9._-]{0,200}$/u;

/**
 * One Item per project memory folder under `config` that holds a MEMORY.md, none when auto memory
 * is off. A folder of memories with no index loads nothing, so it has no Item.
 */
export const claudeMemoryItems = async (
  files: Files,
  config: string | undefined,
  place: Place | undefined,
  enabled: (folder: string) => boolean = () => true,
  now = Date.now(),
): Promise<Item[]> => {
  const folders = new Map<string, { root: string; files: string[] }>();
  for (const path of files.paths) {
    const match = MEMORY.exec(path);
    if (!match || (config !== undefined && match[1] !== config)) continue;
    const [, root, folder, rest] = match as unknown as [string, string, string, string];
    if (!enabled(folder)) continue;
    if (rest === "archive" || rest.startsWith("archive/")) continue;
    const key = `${root}/projects/${folder}`;
    const entry = folders.get(key) ?? { root, files: [] };
    entry.files.push(rest);
    folders.set(key, entry);
  }
  const items: Item[] = [];
  for (const [key, { root, files: names }] of folders) {
    if (!names.includes("MEMORY.md")) continue;
    const folder = key.slice(`${root}/projects/`.length);
    const alias = homeAlias(folder, place);
    const unknownHome = alias === undefined && SOME_HOME.test(folder);
    const folderDigest = await sha256(folder);
    const name = alias ?? (unknownHome ? `~unknown-${folderDigest}` : folder);
    if (!MEMORY_NAME.test(name) || name === "") continue;
    const indexPath = `${key}/memory/MEMORY.md`;
    const index = await files.text(indexPath);
    const size = index === undefined ? await files.size?.(indexPath) : bytesOf(index);
    if (size === undefined || (index === undefined && size <= MAX_FILE_BYTES)) continue;
    const directIndex = (await files.isDirect?.(indexPath)) !== false;
    let latest: number | undefined;
    let stale = 0;
    for (const file of names) {
      const path = `${key}/memory/${file}`;
      const modified = await files.modified?.(path);
      if (modified !== undefined) latest = Math.max(latest ?? 0, modified);
      // A memory is a Markdown file beside the index, as the archive command finds them.
      if (file === "MEMORY.md" || file.includes("/") || !file.endsWith(".md")) continue;
      if (modified === undefined) continue;
      if (now - modified <= STALE_MEMORY_DAYS * 86_400_000) continue;
      if (directIndex && (await files.isDirect?.(path)) === false) continue;
      const text = await files.text(path);
      if (text !== undefined && looksDated(text)) stale += 1;
    }
    const memory: MemoryStats = {
      lines: index === undefined ? null : linesOf(index),
      bytes: size,
      files: names.length,
      stale,
      ...(place && !unknownHome && directIndex ? { folderDigest } : {}),
    };
    if (latest !== undefined) memory.modified = new Date(latest).toISOString().slice(0, 10);
    items.push({
      id: `memory:${name}`,
      ref: { kind: "memory", name },
      harnesses: ["claude-code"],
      scope: "project",
      managedBy: "hand",
      path: `${root}/projects/${name}/memory/MEMORY.md`,
      digest: await sha256(index ?? `oversized-memory:${folderDigest}:${size}`),
      chars:
        index === undefined
          ? { listed: 0, body: 0 }
          : { listed: loadedChars(index), body: index.length },
      modelInvocable: true,
      memory,
    });
  }
  return items;
};
