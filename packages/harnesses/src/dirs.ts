// Spelling paths and reading the variables that move a folder. Pure string work with no imports, so
// the agent locations table (`locations.ts`) builds into a chunk of its own.

export const trimSlash = (path: string) => (path.length > 1 ? path.replace(/\/+$/u, "") : path);

const drive = /^[A-Za-z]:[\\/]/u;
const unc = /^[\\/]{2}[^\\/]+[\\/]+[^\\/]+(?=[\\/]|$)/u;

/** Whether `path` starts at a POSIX, Windows drive or UNC root. */
export const isAbsolute = (path: string) =>
  path.startsWith("/") || drive.test(path) || unc.test(path);

/**
 * `path` by its spelling alone: repeated `/`, `.` segments and a trailing `/` dropped, and each `..`
 * taking back the segment before it without crossing a drive or network share root.
 */
export const normalPath = (path: string): string => {
  if (drive.test(path) || unc.test(path)) path = path.replaceAll("\\", "/");
  const share = unc.exec(path)?.[0];
  const root = share ?? drive.exec(path)?.[0] ?? (path.startsWith("/") ? "/" : "");
  const parts: string[] = [];
  for (const part of path.slice(root.length).split("/")) {
    if (part === "" || part === ".") continue;
    if (part === ".." && parts.length > 0 && parts.at(-1) !== "..") parts.pop();
    else if (part !== ".." || !root) parts.push(part);
  }
  const joined = parts.join("/");
  if (share) return `//${share.slice(2).replace(/\/{2,}/gu, "/")}${joined ? `/${joined}` : ""}`;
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
  const home = place.home.replace(/\/+$/u, "");
  if (value === "~") return normalPath(place.home);
  if (value.startsWith("~/")) return normalPath(home + value.slice(1));
  return normalPath(isAbsolute(value) ? value : `${base.replace(/\/+$/u, "")}/${value}`);
};
