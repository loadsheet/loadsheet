// Spelling paths and reading the variables that move a folder. Pure string work with no imports, so
// the agent locations table (`locations.ts`) builds into a chunk of its own.

export const trimSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/u, "") : path);

/** Whether `path` starts at a root: `/`, or a drive such as `C:\`. */
export const isAbsolute = (path: string) => path.startsWith("/") || /^[A-Za-z]:[\\/]/u.test(path);

/**
 * `path` by its spelling alone: repeated `/`, `.` segments and a trailing `/` dropped, and each `..`
 * taking back the segment before it, as kit does to a source path before it keys it under home. So
 * `//home/u/./.codex/` and `/home/u/.codex` name one folder and get one Files key.
 */
export const normalPath = (path: string): string => {
  if (/^[A-Za-z]:[\\/]/u.test(path)) path = path.replaceAll("\\", "/");
  const root = /^[A-Za-z]:\//u.exec(path)?.[0] ?? (path.startsWith("/") ? "/" : "");
  const parts: string[] = [];
  for (const part of path.slice(root.length).split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") parts.pop();
    else if (part !== ".." || !root) parts.push(part);
  }
  const joined = parts.join("/");
  return `${root}${joined}` || ".";
};

interface EnvPlace {
  readonly home: string;
  readonly env: Readonly<Record<string, string | undefined>>;
}

/**
 * A directory an environment variable names: `~` expanded, and a relative one taken under home.
 * Undefined when the variable is unset or blank.
 */
export const envDir = (place: EnvPlace, name: string, base = place.home): string | undefined => {
  const value = place.env[name]?.trim();
  if (!value) return undefined;
  const home = trimSlash(place.home);
  if (value === "~" || value.startsWith("~/")) return normalPath(home + value.slice(1));
  return normalPath(isAbsolute(value) ? value : `${trimSlash(base)}/${value}`);
};
