// Each skill's SKILL.md and the files of its folder, for the Skills page that `loadsheet --ui` serves on 127.0.0.1.
// They are read when the page asks for them and are never written anywhere: not into the Report,
// the cache, `--json`, a share link or a `build` folder.
import { lstatSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";
import { harnesses } from "@loadsheet/harnesses";
import { machineItems } from "@loadsheet/kit/node";
import type { Report } from "@loadsheet/schema";

/** One file of a skill's folder. */
export interface SkillFile {
  /** Its path inside the folder, with `/` separators. */
  path: string;
  /** Its size in bytes. */
  size: number;
  /** Its text; absent for a binary file, or one over MAX_FILE or past MAX_TOTAL. */
  text?: string;
  /** Set on a file that is not text. */
  binary?: true;
}

/** A skill's folder: its files in path order, and how many more it holds than were listed. */
export interface SkillFolder {
  files: SkillFile[];
  /**
   * Files not listed: 0 when every file is, else at least 1. The walk stops at the first file past
   * MAX_FILES and counts only the files of the folders it had already listed, so this is a lower
   * bound.
   */
  more: number;
}

/**
 * Each skill's main file as text: SKILL.md, or a flat skill's one file. Keyed by the Line path the
 * Report gives the skill (`~/...`, or a path in the project).
 */
export type SkillMains = Record<string, string>;

/** A file larger than this is listed without its text. */
export const MAX_FILE = 256 * 1024;
/** Files listed per skill; past them the walk stops, and `more` says some are left. */
export const MAX_FILES = 200;
/** Text read for one answer, so a huge folder cannot hold the page up. */
export const MAX_TOTAL = 32 * 1024 * 1024;

/** The file with its text, when it is small enough, the budget has room and it is not binary. */
const withText = (file: SkillFile, real: string, budget: { left: number }): SkillFile => {
  if (file.size > MAX_FILE || file.size > budget.left) return file;
  try {
    const body = readFileSync(real);
    // A NUL in the first 8 KB is how git tells a binary file.
    if (body.subarray(0, 8192).includes(0)) return { ...file, binary: true };
    budget.left -= body.length;
    return { ...file, text: body.toString("utf8") };
  } catch {
    return file;
  }
};

const skipped = (name: string) => name.startsWith(".") || name === "node_modules";

/** Whether `path` is `root` or inside it. */
const inside = (root: string, path: string) => path === root || path.startsWith(root + sep);

/**
 * The files of `root`, a real path, with links followed only when they stay inside it. Each real
 * folder is walked once, so a link back to a folder above it ends there and links that fan out
 * cannot multiply the work. `budget` is the text left to read.
 */
const readFolder = (root: string, budget: { left: number }): SkillFolder => {
  const files: SkillFile[] = [];
  const walked = new Set<string>([root]);
  let more = 0;
  // `dir` is the folder as the skill shows it; `real` is where it is on disk.
  const walk = (dir: string, real: string) => {
    let entries;
    try {
      entries = readdirSync(real, { withFileTypes: true }).sort((a, b) =>
        a.name < b.name ? -1 : a.name > b.name ? 1 : 0,
      );
    } catch {
      return;
    }
    for (const entry of entries) {
      if (skipped(entry.name)) continue;
      // Past the cap only the files already listed are counted, with no stat and no walk.
      if (more > 0) {
        if (entry.isFile()) more += 1;
        continue;
      }
      const path = join(dir, entry.name);
      let target = join(real, entry.name);
      let stats;
      try {
        if (entry.isSymbolicLink()) {
          target = realpathSync(target);
          if (!inside(root, target)) continue;
        }
        stats = statSync(target);
      } catch {
        continue;
      }
      if (stats.isDirectory()) {
        if (walked.has(target)) continue;
        walked.add(target);
        walk(path, target);
        continue;
      }
      if (!stats.isFile()) continue;
      if (files.length >= MAX_FILES) {
        more = 1;
        continue;
      }
      files.push(
        withText(
          { path: relative(root, path).split(sep).join("/"), size: stats.size },
          target,
          budget,
        ),
      );
    }
  };
  walk(root, root);
  return { files, more };
};

type Place = { home: string; cwd: string };
const here = (): Place => ({ home: homedir(), cwd: process.cwd() });

/** An Item path (`~/...`, absolute, or in the project) on this machine's disk. */
const onDisk = (at: string, place: Place) =>
  at === "~" || at.startsWith("~/")
    ? join(place.home, at.slice(1))
    : isAbsolute(at)
      ? at
      : resolve(place.cwd, at);

/** A skill this machine's own scan found: its path on disk, and whether it is a folder there. */
export interface LocalSkill {
  path: string;
  folder: boolean;
}

/** The skills this machine's scan finds, by Item path: the only paths SKILL_FILES reads. */
export type LocalSkills = ReadonlyMap<string, LocalSkill>;

/**
 * The skills on this machine's disk, read as its scan reads them. A Report line is no proof: with
 * `--fleet` a line's path may be another machine's install, and whatever is at that path here was
 * never found as a skill.
 */
export const localSkills = async (place: Place = here()): Promise<LocalSkills> => {
  const items = await machineItems(harnesses, { ...place, env: process.env });
  const skills = new Map<string, LocalSkill>();
  for (const item of items) {
    if (item.ref.kind !== "skill" || skills.has(item.path)) continue;
    const path = onDisk(item.path, place);
    const skill = found(path);
    if (skill) skills.set(item.path, { path, folder: skill.folder });
  }
  return skills;
};

/**
 * Where each skill the Report lists is on this machine's disk, by its Line path: only the lines whose
 * path this machine's scan found a skill at. A line seen only on a fleet's other machine has none.
 */
const skillPaths = (report: Report, local: LocalSkills) => {
  const paths = new Map<string, LocalSkill>();
  if (report.mode === "pack") return paths;
  for (const sheet of report.sheet)
    for (const line of sheet.lines) {
      const at = line.path;
      if (line.ref.kind !== "skill" || !line.scope || !at || paths.has(at)) continue;
      const skill = local.get(at);
      if (skill) paths.set(at, skill);
    }
  return paths;
};

/** The real path of a skill and whether it is a folder; undefined when it is not on disk. */
const found = (path: string) => {
  try {
    const real = realpathSync(path);
    const stats = lstatSync(real);
    return stats.isDirectory() || stats.isFile()
      ? { real, folder: stats.isDirectory(), size: stats.size }
      : undefined;
  } catch {
    return undefined;
  }
};

/** The skill on disk now, when it is still what the scan found there: a folder, or one file. */
const still = (skill: LocalSkill) => {
  const now = found(skill.path);
  return now?.folder === skill.folder ? now : undefined;
};

/** Each listed skill's main file, so the page can search every SKILL.md before any folder opens. */
export const readSkillMains = (report: Report, local: LocalSkills): SkillMains => {
  const mains: SkillMains = {};
  const budget = { left: MAX_TOTAL };
  for (const [at, listed] of skillPaths(report, local)) {
    const skill = still(listed);
    if (!skill) continue;
    let file = skill.real;
    let size = skill.size;
    if (skill.folder) {
      // Same rule as the folder's own files: a link out of it is not read.
      const main = found(join(skill.real, "SKILL.md"));
      if (!main || main.folder || !inside(skill.real, main.real)) continue;
      file = main.real;
      size = main.size;
    }
    const text = withText({ path: "SKILL.md", size }, file, budget).text;
    if (text !== undefined) mains[at] = text;
  }
  return mains;
};

/**
 * One listed skill's folder, read when its row opens; undefined for a path the Report lists as no
 * skill, or one this machine's scan found no skill at. A flat skill, one file, is a folder of that
 * one file.
 */
export const readSkillFolder = (
  report: Report,
  local: LocalSkills,
  at: string,
): SkillFolder | undefined => {
  const listed = skillPaths(report, local).get(at);
  const skill = listed && still(listed);
  if (!skill) return undefined;
  const budget = { left: MAX_TOTAL };
  if (skill.folder) return readFolder(skill.real, budget);
  return {
    files: [
      withText({ path: at.slice(at.lastIndexOf("/") + 1), size: skill.size }, skill.real, budget),
    ],
    more: 0,
  };
};
