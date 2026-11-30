// The sync engine on its own, through its barrel: a hand-built Plan and a SyncHost of a program
// that is not fleetrc. Every folder it touches, HOME and git's config included, is a temp one.
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import type { Places } from "@loadsheet/fleet/io";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  type ForkChange,
  forkSkill,
  type GitSource,
  type Hook,
  type LocalSource,
  mergeSkill,
  type Plan,
  type PlanEdit,
  type Source,
  sync,
  type SyncHost,
} from "../src/sync/index.ts";

const PROGRAM = "toolkit";

let root: string;
let home: string;
let places: Places;
let target: string;
let planFile: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "sync-engine-")));
  home = join(root, "home");
  target = join(home, ".fake", "skills");
  mkdirSync(target, { recursive: true });
  // ssh is never run; one that fails stands in for it all the same.
  const bin = join(root, "bin");
  mkdirSync(bin);
  if (process.platform !== "win32") {
    writeFileSync(join(bin, "ssh"), "#!/bin/sh\nexit 255\n");
    chmodSync(join(bin, "ssh"), 0o755);
  }
  const gitConfig = join(root, "gitconfig");
  writeFileSync(
    gitConfig,
    [
      "[user]\n\tname = toolkit test\n\temail = test@example.com",
      "[init]\n\tdefaultBranch = main",
      "[commit]\n\tgpgsign = false",
      "[core]\n\tautocrlf = false",
      '[protocol "file"]\n\tallow = always',
    ].join("\n") + "\n",
  );
  for (const key of Object.keys(process.env))
    if (key.startsWith("GIT_") || key.startsWith("TOOLKIT_")) vi.stubEnv(key, undefined);
  for (const [key, value] of Object.entries({
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, "AppData", "Roaming"),
    LOCALAPPDATA: join(home, "AppData", "Local"),
    XDG_CONFIG_HOME: join(home, ".config"),
    XDG_STATE_HOME: join(home, ".local", "state"),
    XDG_CACHE_HOME: join(home, ".cache"),
    XDG_DATA_HOME: join(home, ".local", "share"),
    CLAUDE_CONFIG_DIR: join(home, ".claude"),
    CODEX_HOME: join(home, ".codex"),
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CEILING_DIRECTORIES: root,
    DO_NOT_TRACK: "1",
    PATH: [bin, process.env.PATH ?? ""].join(delimiter),
  }))
    vi.stubEnv(key, value);
  places = Object.freeze({
    program: PROGRAM,
    state: join(root, "state"),
    config: join(root, "config"),
  });
  planFile = join(root, "plan", "plan.json");
  mkdirSync(dirname(planFile), { recursive: true });
  writeFileSync(planFile, "{}\n");
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const skillMd = (name: string, ...lines: string[]) =>
  `---\nname: ${name}\ndescription: The ${name} skill\n---\n${lines.join("\n")}\n`;

function write(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
}

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();

/** A bare repository with one skill, and the working copy that pushes to it. */
function upstream(name: string, files: Record<string, string>) {
  const bare = join(root, "remotes", `${name}.git`);
  const work = join(root, "upstream", name);
  mkdirSync(bare, { recursive: true });
  git(bare, "init", "--quiet", "--bare");
  mkdirSync(work, { recursive: true });
  git(work, "init", "--quiet");
  for (const [file, text] of Object.entries(files)) write(join(work, file), text);
  git(work, "add", "-A");
  git(work, "commit", "--quiet", "-m", "init");
  git(work, "remote", "add", "origin", bare);
  git(work, "push", "--quiet", "-u", "origin", "main");
  return {
    url: bare,
    head: () => git(work, "rev-parse", "HEAD"),
    commit(changes: Record<string, string>) {
      for (const [file, text] of Object.entries(changes)) write(join(work, file), text);
      git(work, "add", "-A");
      git(work, "commit", "--quiet", "-m", "change");
      git(work, "push", "--quiet", "origin", "main");
    },
  };
}

const local = (id: string, folder: string, adopt = false): LocalSource => ({
  kind: "local",
  id,
  local: folder,
  skills: "skills/*",
  adopt,
  update: "auto",
  origin: planFile,
});

const vendored = (id: string, url: string, exclude?: string[]): GitSource => ({
  kind: "git",
  id,
  git: url,
  update: "auto",
  origin: planFile,
  ...(exclude ? { exclude } : {}),
});

function plan(sources: Source[], extra: { hooks?: Hook[]; forks?: Plan["root"]["forks"] } = {}) {
  return {
    root: {
      file: planFile,
      agents: ["fake"],
      sources,
      forks: extra.forks ?? {},
      hooks: extra.hooks ?? [],
    },
    sources,
    warnings: [],
  } satisfies Plan;
}

/** A host for one fake agent that reads skills from `target`. */
function host(current: () => Plan): SyncHost {
  return {
    load: async () => ({ plan: current(), name: planFile }),
    targets: async () => [{ dir: target, agents: ["fake"] }],
    formerTargets: () => [],
    kinds: { fake: { home: () => join(home, ".fake") } },
    command: PROGRAM,
    version: "9.9.9",
  };
}

/** What the target holds: each entry and where it leads. */
const contents = (dir: string) =>
  Object.fromEntries(readdirSync(dir).map((name) => [name, realpathSync(join(dir, name))]));

/** An editForks that records each change and each call on the PlanEdit it returns. */
function recorder() {
  const changes: ForkChange[] = [];
  const calls: string[] = [];
  const editForks = (change: ForkChange): PlanEdit => {
    changes.push(change);
    return {
      file: planFile,
      push: false,
      check: () => void calls.push("check"),
      save: () => void calls.push("save"),
    };
  };
  return { changes, calls, editForks };
}

describe("the sync engine under another program's name", () => {
  it("links a local folder's skill, names the program, and runs the plan's hooks", async () => {
    const folder = join(root, "mine");
    write(join(folder, "skills", "note", "SKILL.md"), skillMd("note", "note body"));
    const out = join(root, "hook-env.json");
    const record = `require('fs').writeFileSync(process.argv[1], JSON.stringify({ hook: process.env.TOOLKIT_HOOK, changed: process.env.TOOLKIT_CHANGED }))`;
    const current = plan([local("mine", folder)], {
      hooks: [
        { name: "notify", run: `"${process.execPath}" -e "${record}" "${out}"`, on: ["mine:**"] },
      ],
    });

    const report = await sync(
      places,
      host(() => current),
    );

    expect(report.ok, JSON.stringify(report.errors)).toBe(true);
    expect(report).toHaveProperty(PROGRAM, "9.9.9");
    expect(report).not.toHaveProperty("fleetrc");
    expect(report.manifest).toBe(planFile);
    expect(report.skills.added).toEqual(["note"]);
    expect(realpathSync(join(target, "note"))).toBe(join(folder, "skills", "note"));
    expect(existsSync(join(places.state, "state.json"))).toBe(true);
    expect(existsSync(join(places.state, "last-run.json"))).toBe(true);
    expect(existsSync(join(target, ".toolkit-manifest.json"))).toBe(true);
    expect(readdirSync(target).filter((name) => /fleetrc|skillfleet/i.test(name))).toEqual([]);
    expect(report.hooks).toEqual([
      expect.objectContaining({ name: "notify", code: 0, matched: ["mine:skills/note/SKILL.md"] }),
    ]);
    expect(JSON.parse(readFileSync(out, "utf8"))).toEqual({
      hook: "notify",
      changed: "mine:skills/note/SKILL.md",
    });
  });

  it("does nothing on a second run of the same plan", async () => {
    const folder = join(root, "mine");
    write(join(folder, "skills", "note", "SKILL.md"), skillMd("note", "note body"));
    const current = plan([local("mine", folder)]);
    expect(
      (
        await sync(
          places,
          host(() => current),
        )
      ).skills.added,
    ).toEqual(["note"]);
    const before = contents(target);
    const record = readFileSync(join(target, ".toolkit-manifest.json"), "utf8");

    const again = await sync(
      places,
      host(() => current),
    );

    expect(again.ok, JSON.stringify(again.errors)).toBe(true);
    expect(again.skills).toMatchObject({ names: ["note"], added: [], removed: [], updated: [] });
    expect(again.files).toMatchObject({ added: [], removed: [], updated: [] });
    expect(again.hooks).toEqual([]);
    expect(contents(target)).toEqual(before);
    expect(readFileSync(join(target, ".toolkit-manifest.json"), "utf8")).toBe(record);
  });

  it("forks a vendored skill into the personal folder, then merges an upstream change into it", async () => {
    const vendor = upstream("vendor", {
      "skills/tool/SKILL.md": skillMd("tool", "one", "two", "three", "four", "five"),
    });
    const personal = join(root, "personal");
    write(join(personal, "skills", "mine", "SKILL.md"), skillMd("mine", "mine body"));
    let current = plan([local("personal", personal, true), vendored("vendor", vendor.url)]);
    const engine = host(() => current);
    const first = await sync(places, engine);
    expect(first.ok, JSON.stringify(first.errors)).toBe(true);
    expect(first.skills.added.toSorted()).toEqual(["mine", "tool"]);
    const base = vendor.head();

    const { changes, calls, editForks } = recorder();
    const forked = await forkSkill(places, current, "tool", { editForks });

    const forkedDir = join(personal, "skills", "tool");
    expect(forked.to).toBe(forkedDir);
    expect(forked.manifest).toEqual({ file: planFile, push: false });
    expect(changes).toEqual([
      {
        name: "tool",
        fork: { from: vendor.url, path: "skills/tool", base, upstream: "git" },
        exclude: "vendor",
      },
    ]);
    expect(calls).toEqual(["check", "save"]);
    expect(readFileSync(join(forkedDir, "SKILL.md"), "utf8")).toBe(
      skillMd("tool", "one", "two", "three", "four", "five"),
    );
    expect(existsSync(join(places.state, "store", "vendor", "live", "tool"))).toBe(false);

    // What a program's editForks would have written: the fork, and the vendor source leaving it out.
    const change = changes[0] as Extract<ForkChange, { name: string }>;
    current = plan([local("personal", personal, true), vendored("vendor", vendor.url, ["tool"])], {
      forks: { tool: change.fork },
    });
    write(
      join(forkedDir, "SKILL.md"),
      skillMd("tool", "one", "TWO (mine)", "three", "four", "five"),
    );
    vendor.commit({
      "skills/tool/SKILL.md": skillMd("tool", "one", "two", "three", "four", "FIVE (theirs)"),
    });
    const second = await sync(places, engine);
    expect(second.ok, JSON.stringify(second.errors)).toBe(true);
    expect(realpathSync(join(target, "tool"))).toBe(forkedDir);

    const merged = await mergeSkill(places, current, "tool", { editForks });

    expect(merged.conflicts).toEqual([]);
    expect(merged.into).toBe(forkedDir);
    expect(readFileSync(join(forkedDir, "SKILL.md"), "utf8")).toBe(
      skillMd("tool", "one", "TWO (mine)", "three", "four", "FIVE (theirs)"),
    );
    expect(changes[1]).toEqual({ key: "tool", base: vendor.head() });
    expect(calls).toEqual(["check", "save", "save"]);
  });
});
