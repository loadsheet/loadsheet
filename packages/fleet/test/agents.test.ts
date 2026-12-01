// Breaks found by running real agents (Claude Code, Codex, Gemini CLI, OpenCode, Copilot CLI, Grok,
// Goose, Amp) against the folders fleetrc links. Each case states what a user should get; they
// fail until the matching fix lands.
import { existsSync, lstatSync, mkdirSync, readdirSync, rmSync, symlinkSync } from "node:fs";
import { join, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vite-plus/test";
import type { Report } from "../src/report.ts";
import type { State } from "../src/state.ts";
import {
  type Machine,
  isLink,
  isWindows,
  linkOf,
  machine,
  read,
  remote,
  skillMd,
  skills,
  writeFiles,
} from "./fixture.ts";

const names = (dir: string) =>
  existsSync(dir) ? readdirSync(dir).filter((n) => !n.startsWith(".")) : [];

const isFile = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isFile() ?? false;

/**
 * Skills whose SKILL.md is a link, as people keep one text for two skills: `rel` links to a file in
 * its own folder, `shared` to one elsewhere in the repository, `abs` by absolute path.
 */
function linkedSkillMds(m: Machine, dir: string) {
  writeFiles(dir, {
    "skills/rel/body.md": skillMd("rel"),
    "docs/shared.md": skillMd("shared"),
    "skills/plain/SKILL.md": skillMd("plain"),
  });
  mkdirSync(join(dir, "skills/shared"), { recursive: true });
  mkdirSync(join(dir, "skills/abs"), { recursive: true });
  writeFiles(m.root, { "elsewhere/abs.md": skillMd("abs") });
  symlinkSync("body.md", join(dir, "skills/rel/SKILL.md"), "file");
  symlinkSync(join("..", "..", "docs", "shared.md"), join(dir, "skills/shared/SKILL.md"), "file");
  symlinkSync(join(m.root, "elsewhere/abs.md"), join(dir, "skills/abs/SKILL.md"), "file");
}

describe("agents", () => {
  // Gemini CLI 0.68 reads both ~/.gemini/skills and ~/.agents/skills. When a name is in both, it
  // shows "Skill conflict detected: ... is overriding the same skill" once per skill on every start.
  // `npx skills add -g` installs Gemini's skills only into ~/.agents/skills for this reason.
  it("A1. Gemini CLI sees each skill once when Codex is also linked", async () => {
    const m = machine();
    const vendor = remote(m, "vendor", skills("skills/", "alpha", "beta"));
    const manifest = m.manifest({
      agents: ["codex", "gemini-cli"],
      sources: [{ id: "vendor", git: vendor.url }],
    });
    const init = await m.run("init", manifest, "--no-hooks");
    expect(init.code, init.stderr).toBe(0);
    const canonical = names(m.at(".agents/skills"));
    expect(canonical).toEqual(["alpha", "beta"]);
    const both = names(m.at(".gemini/skills")).filter((name) => canonical.includes(name));
    expect(both).toEqual([]);
  });

  // Before 0.0.1, fleetrc linked every skill into Gemini's own folder as well.
  it("A1b. sync removes the links it made in Gemini's own folder once ~/.agents/skills holds them", async () => {
    const m = machine();
    const vendor = remote(m, "vendor", skills("skills/", "alpha", "beta"));
    const sources = [{ id: "vendor", git: vendor.url }];
    const manifest = m.manifest({ agents: ["gemini-cli"], sources });
    expect((await m.run("init", manifest, "--no-hooks")).code).toBe(0);
    expect(names(m.at(".gemini/skills"))).toEqual(["alpha", "beta"]);
    writeFiles(m.at(".gemini/skills"), { "mine/SKILL.md": skillMd("mine") });

    m.manifest({ agents: ["codex", "gemini-cli"], sources });
    const report = await m.json("sync");
    expect(report.ok, report.errors.join("\n")).toBe(true);
    expect(names(m.at(".agents/skills"))).toEqual(["alpha", "beta"]);
    // Gemini's own skill stays; the links and fleetrc's record of them go.
    expect(readdirSync(m.at(".gemini/skills"))).toEqual(["mine"]);
    expect(report.targets.find((t) => t.dir === m.at(".gemini/skills"))?.removed).toEqual([
      "alpha",
      "beta",
    ]);
    expect((await m.run("sync")).stdout).toMatch(/^fleetrc: linked 2 skills into 1 folder$/m);
  });

  // A folder that is another path to ~/.agents/skills is not a former target to empty.
  it("A1c. sync leaves ~/.agents/skills alone when an agent's own folder leads to it", async () => {
    const m = machine();
    const vendor = remote(m, "vendor", skills("skills/", "alpha"));
    rmSync(m.at(".config/opencode"), { recursive: true });
    mkdirSync(m.at(".agents/skills"), { recursive: true });
    symlinkSync(m.at(".agents"), m.at(".config/opencode"), isWindows ? "junction" : "dir");
    const manifest = m.manifest({
      agents: ["codex", "opencode"],
      sources: [{ id: "vendor", git: vendor.url }],
    });
    expect((await m.run("init", manifest, "--no-hooks")).code).toBe(0);
    expect((await m.run("sync")).code).toBe(0);
    expect(isLink(m.at(".agents/skills/alpha"))).toBe(true);
    expect(linkOf(m.at(".agents/skills/alpha"))).toBe(
      join(m.stateDir, "store", "vendor", "live", "alpha"),
    );
  });

  // Codex and Cursor list no skill whose SKILL.md is a link, and say nothing about it.
  it("A3. a fetched skill whose SKILL.md is a link is stored with the file itself", async () => {
    const m = machine();
    const vendor = remote(m, "vendor", { "README.md": "vendor\n" });
    linkedSkillMds(m, vendor.work);
    m.git(vendor.work, "add", "-A");
    m.git(vendor.work, "commit", "--quiet", "-m", "links");
    m.git(vendor.work, "push", "--quiet", "origin", "main");
    const manifest = m.manifest({
      agents: ["codex"],
      sources: [{ id: "vendor", git: vendor.url, skills: "skills/*" }],
    });
    const init = await m.run("init", manifest, "--no-hooks");
    expect(init.code, init.stderr).toBe(0);
    // A link that leaves the source would copy a file of this machine into the store.
    expect(init.stdout).toContain(
      'vendor: skipped the skill "abs": its SKILL.md links to a file outside the source',
    );
    expect(names(m.at(".agents/skills"))).toEqual(["plain", "rel", "shared"]);
    for (const name of ["plain", "rel", "shared"]) {
      const file = m.at(".agents/skills", name, "SKILL.md");
      expect(isFile(file), name).toBe(true);
      expect(read(file)).toBe(skillMd(name));
    }
    const again = await m.json("sync");
    expect(again.skills.updated).toEqual([]);
    expect(again.edited).toEqual([]);
  });

  it("A3b. sync warns that Codex and Cursor won't load a skill linked in place whose SKILL.md is a link", async () => {
    const m = machine();
    const folder = join(m.root, "mine");
    linkedSkillMds(m, folder);
    const manifest = m.manifest({
      agents: ["claude-code", "codex", "cursor"],
      sources: [{ id: "mine", local: folder, skills: "skills/*" }],
    });
    const init = await m.run("init", manifest, "--no-hooks");
    expect(init.code, init.stderr).toBe(0);
    expect(names(m.at(".agents/skills"))).toEqual(["abs", "plain", "rel", "shared"]);
    const report = await m.json("sync");
    const warned = report.warnings.filter((warning) => warning.includes("SKILL.md is a symlink"));
    expect(warned.map((warning) => warning.split(":")[1]!.trim())).toEqual([
      "Codex and Cursor won't load abs",
      "Codex and Cursor won't load rel",
      "Codex and Cursor won't load shared",
    ]);
    // Claude Code follows the link, so a manifest for it alone has nothing to warn about.
    m.manifest({
      agents: ["claude-code"],
      sources: [{ id: "mine", local: folder, skills: "skills/*" }],
    });
    const claude = await m.json("sync");
    expect(claude.warnings.filter((warning) => warning.includes("SKILL.md"))).toEqual([]);
  });

  it("A3c. sync --copy copies a linked SKILL.md as a file, and the next --copy changes nothing", async () => {
    const m = machine();
    const folder = join(m.root, "mine");
    linkedSkillMds(m, folder);
    const manifest = m.manifest({
      agents: ["codex"],
      sources: [{ id: "mine", local: folder, skills: "skills/*" }],
    });
    expect((await m.run("init", manifest, "--no-hooks")).code).toBe(0);
    const copied = await m.json("sync", "--copy");
    expect(copied.warnings.filter((warning) => warning.includes("SKILL.md"))).toEqual([]);
    for (const name of ["abs", "plain", "rel", "shared"]) {
      const file = m.at(".agents/skills", name, "SKILL.md");
      expect(isFile(file), name).toBe(true);
      expect(read(file)).toBe(skillMd(name));
    }
    const again = await m.json<{ targets: { replaced: string[]; warnings: string[] }[] }>(
      "sync",
      "--copy",
    );
    expect(again.targets.flatMap((target) => target.replaced)).toEqual([]);
    expect(again.targets.flatMap((target) => target.warnings)).toEqual([]);
  });

  // `skills` reads these to find an agent's folder. The timer runs without the shell's profile, so
  // without them it links ~/.grok/skills while Grok reads $GROK_HOME/skills.
  it.each([
    "CLAUDE_CONFIG_DIR",
    "CODEX_HOME",
    "GROK_HOME",
    "VIBE_HOME",
    "HERMES_HOME",
    "AUTOHAND_HOME",
    "SARVAM_HOME",
    "REASONIX_HOME",
  ])("A2. the timer keeps %s, which places an agent's skills folder", async (key) => {
    const { timerEnv } = await import("../src/selfinstall.ts");
    const saved = process.env[key];
    process.env[key] = "/somewhere/else";
    try {
      expect(timerEnv(undefined, process.execPath)[key]).toBe("/somewhere/else");
    } finally {
      if (saved === undefined) delete process.env[key];
      else process.env[key] = saved;
    }
  });

  it("keeps relocated profiles when a background sync starts in the state directory", async () => {
    const m = machine();
    const folder = join(m.root, "source");
    const env = {
      CLAUDE_CONFIG_DIR: "claude-profile",
      GEMINI_CLI_HOME: "gemini-profile",
      COPILOT_HOME: "~/copilot-profile",
      PI_CODING_AGENT_DIR: "pi-profile",
    };
    const foreground = { env, cwd: m.root };
    const file = "skills/one/SKILL.md";
    const hook = "skills/fleetrc/hooks/hooks.json";
    writeFiles(folder, {
      [file]: skillMd("one"),
      "hooks.json": JSON.stringify({
        hooks: { PreToolUse: [{ hooks: [{ type: "command", command: "echo one" }] }] },
      }),
    });
    const manifest = m.manifest({
      agents: ["claude-code", "gemini-cli", "github-copilot", "pi"],
      sources: [
        {
          id: "local",
          local: folder,
          skills: "skills/*",
          agentHooks: { "claude-code": "hooks.json" },
        },
      ],
    });
    const init = await m.runWith(foreground, "init", manifest, "--copy");
    expect(init.code, init.stderr).toBe(0);
    const profiles = [
      m.at("claude-profile"),
      join(m.root, "gemini-profile/.gemini"),
      m.at("copilot-profile"),
      m.at("pi-profile"),
    ];
    for (const profile of profiles) expect(read(join(profile, file))).toBe(skillMd("one"));
    expect(read(join(profiles[0]!, hook))).toContain("echo one");
    expect(read(m.at("claude-profile/settings.json"))).toContain("SessionStart");
    const backgroundEnv = JSON.parse(read(join(m.stateDir, "hook-env.json"))) as NodeJS.ProcessEnv;
    const changed = skillMd("one") + "\nUpdated.\n";
    writeFiles(folder, { [file]: changed });
    const sync = await m.runWith({ env: backgroundEnv, cwd: m.stateDir }, "sync", "--copy");
    expect(sync.code, sync.stderr).toBe(0);
    for (const profile of profiles) expect(read(join(profile, file))).toBe(changed);
    for (const profile of [".claude", ".gemini", ".copilot", ".pi/agent"])
      expect(existsSync(m.at(profile, file))).toBe(false);
    expect(existsSync(join(m.root, "claude-profile"))).toBe(false);
    expect(existsSync(join(m.stateDir, "gemini-profile"))).toBe(false);
  });

  it.each(["original", "different", "empty"])(
    "keeps ambiguous Codex ownership out of the %s profile",
    async (target) => {
      const m = machine();
      const folder = join(m.root, "source");
      const profile = m.at("codex-profile");
      const env = { CODEX_HOME: "codex-profile" };
      const write = (value: string) =>
        writeFiles(folder, {
          "skills/one/SKILL.md": skillMd("one"),
          "AGENTS.md": `Instructions ${value}\n`,
          "mcp.json": JSON.stringify({ mcpServers: { docs: { command: `mcp-${value}` } } }),
          "hooks.json": JSON.stringify({
            hooks: { PreToolUse: [{ hooks: [{ type: "command", command: `echo ${value}` }] }] },
          }),
        });
      write("before");
      const manifest = m.manifest({
        agents: ["codex"],
        sources: [
          {
            id: "local",
            local: folder,
            skills: "skills/*",
            instructions: { codex: "AGENTS.md" },
            mcp: "mcp.json",
            agentHooks: { codex: "hooks.json" },
          },
        ],
      });
      const init = await m.runWith({ env }, "init", manifest, "--copy", "--no-hooks");
      expect(init.code, init.stderr).toBe(0);
      const statePath = join(m.stateDir, "state.json");
      const state = JSON.parse(read(statePath)) as State;
      const file = join(profile, "AGENTS.md");
      expect(state.links![file]).toBeDefined();
      state.links![relative(m.home, file)] = state.links![file]!;
      delete state.links![file];
      expect(Object.keys(state.entries!).sort()).toEqual([
        "agentHooks/codex/local/PreToolUse/0",
        "mcp/codex/docs",
      ]);
      for (const record of Object.values(state.entries!))
        record.file = relative(m.home, record.file);
      writeFiles(m.stateDir, { "state.json": JSON.stringify(state) });

      const original = Object.fromEntries(
        ["AGENTS.md", "config.toml", "hooks.json"].map((name) => [name, read(join(profile, name))]),
      );
      write("after");
      const cwd = join(m.root, "other-cwd");
      mkdirSync(cwd);
      const otherProfile = join(cwd, "codex-profile");
      if (target === "different") writeFiles(otherProfile, original);
      const override = { CODEX_HOME: target === "original" ? profile : otherProfile };
      if (target === "original") {
        const before = read(statePath);
        const preview = await m.runWith(
          { env: override, cwd },
          "sync",
          "--copy",
          "--dry-run",
          "--json",
        );
        expect(preview.code, preview.stderr).toBe(0);
        const report = JSON.parse(preview.stdout) as Report;
        expect(report.files.foreign).toContain(file);
        expect(read(statePath)).toBe(before);
        expect(report.warnings.join("\n")).toContain(
          "legacy ownership paths have no recorded base directory",
        );
      }
      const sync = await m.runWith({ env: override, cwd }, "sync", "--copy", "--json");
      expect(sync.code, sync.stderr).toBe(0);
      for (const [name, content] of Object.entries(original)) {
        expect(read(join(profile, name)), name).toBe(content);
        if (target === "different") expect(read(join(otherProfile, name)), name).toBe(content);
      }
      const saved = JSON.parse(read(statePath)) as State;
      if (target === "empty") {
        expect(saved.links?.[join(otherProfile, "AGENTS.md")]).toBeDefined();
        expect(Object.keys(saved.entries ?? {}).sort()).toEqual(Object.keys(state.entries!).sort());
        const warning = (JSON.parse(sync.stdout) as Report).warnings.join("\n");
        expect(warning).toContain("otherMcpEntries[absoluteFile][id]");
        expect(warning).toContain("otherHookEntries[absoluteFile][id]");
      } else {
        expect(saved.links).toBeUndefined();
        expect(saved.entries).toBeUndefined();
      }
      expect(saved.otherMcpEntries).toBeUndefined();
      expect(saved.otherHookEntries).toBeUndefined();
      expect(saved.unresolvedOwnership).toEqual({ links: state.links, entries: state.entries });

      const retry = await m.runWith({ env: override, cwd }, "sync", "--copy");
      expect(retry.code, retry.stderr).toBe(0);
      expect(JSON.parse(read(statePath)).unresolvedOwnership).toEqual(saved.unresolvedOwnership);

      if (target === "different") return;
      const { unresolvedOwnership, ...recovered } = saved;
      (recovered.links ??= {})[file] = unresolvedOwnership!.links![relative(m.home, file)]!;
      for (const [id, record] of Object.entries(unresolvedOwnership!.entries!)) {
        record.file = join(m.home, record.file);
        const section = id.startsWith("mcp/") ? "otherMcpEntries" : "otherHookEntries";
        ((recovered[section] ??= {})[record.file] ??= {})[id] = record;
      }
      writeFiles(m.stateDir, { "state.json": JSON.stringify(recovered) });
      const recoveredSync = await m.runWith(
        { env: { CODEX_HOME: profile }, cwd },
        "sync",
        "--copy",
      );
      expect(recoveredSync.code, recoveredSync.stderr).toBe(0);
      expect(read(file)).toBe("Instructions after\n");
      expect(read(join(profile, "config.toml"))).toContain("mcp-after");
      expect(read(join(profile, "hooks.json"))).toContain("echo after");
      if (target === "empty") {
        write("newer");
        const next = await m.runWith({ env: override, cwd }, "sync", "--copy");
        expect(next.code, next.stderr).toBe(0);
        expect(read(join(otherProfile, "AGENTS.md"))).toBe("Instructions newer\n");
        expect(read(join(otherProfile, "config.toml"))).toContain("mcp-newer");
        expect(read(join(otherProfile, "hooks.json"))).toContain("echo newer");
        expect(read(join(profile, "config.toml"))).toContain("mcp-after");
        expect(read(join(profile, "hooks.json"))).toContain("echo after");
      }
    },
  );

  it.skipIf(isWindows)(
    "updates a managed copy through a relocated Copilot skills symlink",
    async () => {
      const m = machine();
      const folder = join(m.root, "source");
      const skill = "skills/one/SKILL.md";
      writeFiles(folder, { [skill]: skillMd("one") });
      const manifest = m.manifest({
        agents: ["github-copilot"],
        sources: [{ id: "local", local: folder, skills: "skills/*" }],
      });
      const init = await m.run("init", manifest, "--copy", "--no-hooks");
      expect(init.code, init.stderr).toBe(0);
      const legacy = m.at(".copilot", "skills");
      expect(read(m.at(".copilot", skill))).toBe(skillMd("one"));
      const profile = m.at("copilot-profile");
      mkdirSync(profile);
      symlinkSync(legacy, join(profile, "skills"), "dir");
      writeFiles(folder, { [skill]: skillMd("one", "Updated through the alias.") });
      const sync = await m.runWith({ env: { COPILOT_HOME: profile } }, "sync", "--copy");
      expect(sync.code, sync.stderr).toBe(0);
      expect(read(m.at(".copilot", skill))).toContain("Updated through the alias.");
    },
  );

  it.skipIf(isWindows)(
    "does not prune the active Copilot directory through a second mount path",
    async () => {
      const m = machine();
      const folder = join(m.root, "source");
      const skill = "skills/one/SKILL.md";
      writeFiles(folder, { [skill]: skillMd("one") });
      const manifest = m.manifest({
        agents: ["github-copilot"],
        sources: [{ id: "local", local: folder, skills: "skills/*" }],
      });
      const init = await m.run("init", manifest, "--copy", "--no-hooks");
      expect(init.code, init.stderr).toBe(0);
      const profile = m.at("copilot-profile");
      symlinkSync(m.at(".copilot"), profile, "dir");
      const preload = join(m.root, "mount-path.mjs");
      writeFiles(m.root, {
        "mount-path.mjs": `
      import { realpathSync } from 'node:fs';
      const real = realpathSync.native;
      realpathSync.native = (path, ...args) => path === ${JSON.stringify(join(profile, "skills"))}
        ? path : real(path, ...args);
    `,
      });
      writeFiles(folder, { [skill]: skillMd("one", "Updated through the mount.") });
      const sync = await m.runWith(
        {
          env: {
            COPILOT_HOME: profile,
            NODE_OPTIONS: `${m.env.NODE_OPTIONS} --import=${pathToFileURL(preload).href}`,
          },
        },
        "sync",
        "--copy",
      );
      expect(sync.code, sync.stderr).toBe(0);
      expect(read(m.at(".copilot", skill))).toContain("Updated through the mount.");
    },
  );
});
