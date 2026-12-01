// Where each agent reads the files fleetrc links besides skills (its user-level instruction file,
// its subagents and its commands), and where it keeps the MCP servers and hooks fleetrc merges in
// (entrysync.ts). Each cell is the agent's documented user-level location; a cell the vendor's
// docs do not confirm is left out.
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { normalize } from "node:path";
import { agentLocations } from "@loadsheet/harnesses/locations";

/** Kinds of single files a source can provide, besides skills. */
export const FILE_KINDS = ["instructions", "subagents", "commands"] as const;
export type FileKind = (typeof FILE_KINDS)[number];

/**
 * Kinds of definition files a source can provide, vendored like files but never linked: their
 * entries are merged into each agent's own config (entrysync.ts). Only the root manifest's
 * sources may set them, since an MCP server or a hook runs a command.
 */
export const DEFINITION_KINDS = ["mcp", "agentHooks"] as const;
export type DefinitionKind = (typeof DEFINITION_KINDS)[number];

/** Every kind of item a source keeps besides skills. */
export const ITEM_KINDS = [...FILE_KINDS, ...DEFINITION_KINDS] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export const isFileKind = (kind: string): kind is FileKind => FILE_KINDS.includes(kind as FileKind);

/** Where an agent keeps its MCP servers: a file and the key that holds them. */
export interface McpCell {
  file: () => string;
  /** `json` also covers a `.jsonc` file the cell picks, which is edited as JSONC. */
  format: "json" | "jsonc" | "toml";
  /** The key path of the servers object, such as `["mcpServers"]`. */
  key: readonly string[];
}

/**
 * How fleetrc gives an agent its hooks:
 * - `plugin`: a plugin folder fleetrc owns (Claude Code);
 * - `file`: a hooks.json whose groups keep their slots, since the agent keys approval by position
 *   (Codex);
 * - `entries`: marked entries under `hooks` in a JSON file the agent shares with the user, each
 *   added, changed or removed alone (Gemini CLI, Cursor);
 * - `files`: one owned file per definition (Grok).
 */
export type AgentHooksCell =
  | { style: "plugin" }
  | { style: "file"; file: () => string }
  | {
      style: "entries";
      file: () => string;
      format: "json" | "jsonc";
      /** Top-level keys a file fleetrc creates starts with. */
      seed?: Readonly<Record<string, unknown>>;
    }
  | { style: "files"; dir: () => string; prefix: string };

export interface AgentKinds {
  /** The agent's config folder, with the overrides the agent and `skills` honor. */
  home: () => string;
  instructions?: () => string;
  subagents?: () => string;
  commands?: () => string;
  mcp?: McpCell;
  agentHooks?: AgentHooksCell;
}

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
