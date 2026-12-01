// Where each agent reads the files fleetrc links besides skills (its user-level instruction file,
// its subagents and its commands), and where it keeps the MCP servers and hooks fleetrc merges in
// (entrysync.ts). Each cell is the agent's documented user-level location; a cell the vendor's
// docs do not confirm is left out.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { normalize } from "node:path";
import { agentLocations } from "@loadsheet/harnesses/locations";
import { type AgentHooksCell, type AgentKinds, FILE_KINDS, type FileKind } from "./sync/index.ts";

export const currentPlace = (): Parameters<typeof agentLocations>[1] => ({
  home: homedir(),
  env: process.env,
  cwd: process.cwd(),
  pathStyle: process.platform === "win32" ? "win32" : "posix",
});

const writerAgents = [
  "claude-code",
  "codex",
  "grok",
  "gemini-cli",
  "opencode",
  "cursor",
  "github-copilot",
] as const;

function writerKinds(id: (typeof writerAgents)[number]): AgentKinds {
  const locations = () => agentLocations(id, currentPlace());
  const { instructions, subagents, commands, mcp, hooks } = locations();
  const agentHooks: AgentHooksCell | undefined =
    hooks &&
    (() => {
      switch (hooks.style) {
        case "plugin":
          return hooks;
        case "files":
          return {
            ...hooks,
            dir: () => {
              const current = locations().hooks;
              return normalize(current?.style === "files" ? current.dir : hooks.dir);
            },
          };
        case "file":
        case "entries":
          return {
            ...hooks,
            file: () => {
              const current = locations().hooks;
              return normalize(current?.style === hooks.style ? current.file : hooks.file);
            },
          };
      }
    })();
  return {
    home: () => normalize(locations().home),
    ...(instructions && { instructions: () => normalize(locations().instructions!.file) }),
    ...(subagents && { subagents: () => normalize(locations().subagents!.dir) }),
    ...(commands && id !== "grok" && { commands: () => normalize(locations().commands!.dir) }),
    ...(mcp && {
      mcp: {
        format: mcp.format,
        key: mcp.key,
        file: () => {
          const files = locations().mcp!.files;
          return normalize(files.findLast((file) => existsSync(file)) ?? files[0]!);
        },
      },
    }),
    ...(agentHooks && { agentHooks }),
  };
}

/** The agents fleetrc links non-skill files into, by `skills` agent id. */
export const AGENT_KINDS: Readonly<Record<string, AgentKinds>> = Object.fromEntries(
  writerAgents.map((id) => [id, writerKinds(id)]),
);

/**
 * The agents a manifest string sends a kind to: an instructions file goes to every agent with one,
 * subagents and commands to Claude Code only, since other agents read other formats.
 */
export function defaultAgents(kind: FileKind): string[] {
  return kind === "instructions" ? agentsWith(kind) : ["claude-code"];
}

/** The agents that read `kind`, in table order. */
export const agentsWith = (kind: FileKind): string[] =>
  Object.keys(AGENT_KINDS).filter((agent) => AGENT_KINDS[agent]![kind] !== undefined);

/**
 * Where `agent` reads `kind`: the instruction file, or the subagents or commands folder. Undefined
 * when the agent has none.
 */
export function kindPath(agent: string, kind: FileKind): string | undefined {
  const cell = Object.hasOwn(AGENT_KINDS, agent) ? AGENT_KINDS[agent]! : undefined;
  return cell?.[kind]?.();
}

/** Each kind `agent` reads, with its path, for `fleetrc agents`. */
export function agentKindPaths(agent: string): Partial<Record<FileKind, string>> {
  const out: Partial<Record<FileKind, string>> = {};
  for (const kind of FILE_KINDS) {
    const path = kindPath(agent, kind);
    if (path) out[kind] = path;
  }
  return out;
}
