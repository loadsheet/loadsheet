// What a rollout names: its client, skills, instructions, MCP servers and tools.
import { recordOf } from "../json.ts";
import type { CodexState } from "../codex-transcripts.ts";

/** The user instruction file's item name: Codex loads `AGENTS.md` (or `AGENTS.override.md`) from its home. */
export const CODEX_INSTRUCTIONS = "~/.codex/AGENTS.md";

const LOCATOR_KINDS = "file|executor package|cloud package|custom resource";
const SKILL_LINE = new RegExp(`^- (.+?): (?:(.*) )?\\((?:${LOCATOR_KINDS}): (.+)\\)$`, "u");
const ROOT_LINE = /^- `(r\d+)` = `(.+)`$/u;
// A match starts only where a path can: tried from inside a long word, the scan would run to the
// word's end from each of its characters.
export const SKILL_REF = /(?<![^\s"'`()<>;|&=\\])[^\s"'`()<>;|&=\\]*SKILL\.md/gu;
export const MCP_REF = /\bmcp__([A-Za-z0-9_-]+)/gu;
/** The whole fragment Codex injects for a `$skill` mention, tags and all. */
export const USER_SKILL =
  /^<skill>\n<name>([^<\n]+)<\/name>\n<path>[^<\n]+<\/path>(?:\n<resource_access>[^\n]*<\/resource_access>)?\n[\s\S]*\n<\/skill>$/u;
/** A subagent role Codex names, kept as a plain name. */
export const AGENT_ROLE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}$/u;
/** A name Codex takes for a skill: words with single spaces between them, and no markup, path or invisible characters. */
export const SKILL_NAME = /^(?=.{1,128}$)[^\s<>/\\\p{C}]+(?: [^\s<>/\\\p{C}]+)*$/u;
/** The tool whose input is code that can call MCP tools; shell tools are never scanned for `mcp__`. */
export const CODE_TOOL = "exec";
/** An originator or source such as `codex_cli_rs` or `T3 Code`; anything else is not kept. */
const CLIENT = /^(?=.{1,64}$)[A-Za-z0-9_.-]+(?: [A-Za-z0-9_.-]+)*$/u;

const client = (text: unknown) =>
  typeof text === "string" && CLIENT.test(text) ? text : undefined;

/**
 * A Codex session's `via`: the client that started it (`originator`), else its source when that
 * is a plain name, else `subagent` for a spawned subagent, else `unknown`. The rollouts and the
 * state database read it the same way.
 */
export const codexVia = (originator: unknown, source: unknown, spawned: boolean): string =>
  client(originator) ?? client(source) ?? (spawned ? "subagent" : "unknown");
export const VERSION = /^[A-Za-z0-9_.+-]{1,32}$/u;
/** A model name such as `gpt-6.1-sol`; anything else counts as `unknown`. */
export const MODEL = /^[A-Za-z0-9_.:@+/-]{1,64}$/u;
const PROJECT_DOC = "\n\n--- project-doc ---\n\n";
const INSTRUCTIONS_OPEN = "<INSTRUCTIONS>\n";
const INSTRUCTIONS_CLOSE = "\n</INSTRUCTIONS>";

/** A short, non-reversible tag for a skill root, so State can match paths without holding one. */
const rootHash = (root: string): string => {
  let hash = 0x811c9dc5;
  for (let index = 0; index < root.length; index += 1) {
    hash ^= root.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
};

const trimSlash = (path: string) => path.replace(/\/+$/u, "");
const baseOf = (name: string) => name.slice(name.lastIndexOf(":") + 1);

// Where a shell command starts: a line, `;`, `&&`, a pipe, a subshell, a backquote, or a string a
// tool call's arguments or code open, as `cmd:"`, `"cmd": "` or `["bash", "-lc", "`.
const COMMAND_START = /[\n;&|(){}`]|[:=,[]\s*["']/gu;
// A path that is one argument of an argv array, as the shell tool's `["cat", "<path>"]`: the
// array's earlier arguments, ending at the quote that opens the path.
const ARGV_BEFORE = /\[\s*"[^"]*"(?:\s*,\s*"[^"]*")*\s*,\s*"$/u;
// Words before a command: a shell's `-c`, an environment assignment, or a wrapper such as `sudo`.
const WRAPPER =
  /^(?:bash|sh|zsh|dash|-\w+|\w+=\S*|sudo|env|command|exec|nice|time|timeout|\d+[smh]?)$/u;
// Commands that print a file for the model to read. A search, listing, count, diff or copy names a
// SKILL.md without opening the skill.
const READER = /^(?:cat|bat|batcat|head|tail|sed|nl|less|more|awk|Get-Content)$/u;

/** Whether the shell command around `text[index]` reads the file named there, as `cat` or `sed -n` do. */
export const readsFileAt = (text: string, index: number): boolean => {
  const before = text.slice(0, index);
  const argv = ARGV_BEFORE.exec(before.slice(-1000));
  let start = 0;
  for (const match of before.matchAll(COMMAND_START)) start = match.index + match[0].length;
  const words = argv
    ? [...argv[0].matchAll(/"([^"]*)"/gu)].map((word) => word[1]!)
    : before.slice(start).split(/\s+/u);
  const command = words
    .map((word) => word.replace(/^["']+/u, ""))
    .find((word) => word !== "" && !WRAPPER.test(word));
  return command !== undefined && READER.test(command.slice(command.lastIndexOf("/") + 1));
};

/** Expands the first `{a,b}` group of a path, recursively; a path without one is itself. */
export const expandBraces = (path: string): string[] => {
  const match = /\{([^{}]*)\}/u.exec(path);
  if (!match) return [path];
  const head = path.slice(0, match.index);
  const tail = path.slice(match.index + match[0].length);
  return match[1]!.split(",").flatMap((part) => expandBraces(head + part + tail));
};

export const isoDay = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const time = Date.parse(value);
  return Number.isNaN(time) ? undefined : new Date(time).toISOString().slice(0, 10);
};

/** The texts of a `response_item` message's content parts. */
export const texts = (payload: Record<string, unknown>): string[] =>
  Array.isArray(payload.content)
    ? payload.content.flatMap((part) => {
        const text = recordOf(part)?.text;
        return typeof text === "string" ? [text] : [];
      })
    : [];

/**
 * The item name of every project `AGENTS.md` a session loads, root and nested together. No folder
 * or project name goes in it.
 */
export const PROJECT_INSTRUCTIONS = "project/AGENTS.md";

export interface Instructions {
  user: string;
  project: string;
}

/**
 * An AGENTS.md fragment's two parts. A bare header holds only the user's file. Under a
 * `for <dir>` header the user's file comes before the project-doc separator and the project's
 * files after it; with no separator, only project docs loaded.
 */
export const splitInstructions = (text: string, forDirectory: boolean): Instructions => {
  if (!forDirectory) return { user: text, project: "" };
  const separator = text.indexOf(PROJECT_DOC);
  return separator === -1
    ? { user: "", project: text }
    : { user: text.slice(0, separator), project: text.slice(separator + PROJECT_DOC.length) };
};

export const instructionsFromFragment = (fragment: string): Instructions | undefined => {
  const header = /^# AGENTS\.md instructions( for [^\n]*)?\n\n/u.exec(fragment);
  if (!header) return undefined;
  const open = fragment.indexOf(INSTRUCTIONS_OPEN, header[0].length);
  const close = fragment.lastIndexOf(INSTRUCTIONS_CLOSE);
  if (open === -1 || close < open) return undefined;
  return splitInstructions(fragment.slice(open + INSTRUCTIONS_OPEN.length, close), !!header[1]);
};

/** A section's text up to its first closing tag, or undefined when it has none. */
export const section = (text: string, close: string): string | undefined => {
  const end = text.indexOf(close);
  return end === -1 ? undefined : text.slice(0, end);
};

/** Reads the skills section's lines into State and returns one `listed` per skill. */
export const readSkillListing = (
  body: string,
  state: CodexState,
  emit: (fact: ListedInput) => void,
) => {
  const lines = body.split("\n");
  const roots = new Map<string, string>();
  for (const line of lines) {
    const root = ROOT_LINE.exec(line);
    if (root) roots.set(root[1]!, trimSlash(root[2]!));
  }
  // A name in two roots (a repo's and the user's) is listed twice: one Fact carries both lines.
  const chars = new Map<string, { chars: number; bare: boolean }>();
  for (const line of lines) {
    const match = SKILL_LINE.exec(line);
    // Codex writes a skill's name and description on one line, so a line whose name is not a
    // skill's name is other text, such as a description's second line holding a path.
    if (!match || !SKILL_NAME.test(match[1]!)) continue;
    const name = match[1]!;
    const known = chars.get(name);
    chars.set(name, {
      chars: (known?.chars ?? 0) + line.length + 1,
      bare: (known?.bare ?? true) && !match[2],
    });
    const locator = match[3]!;
    const slash = locator.indexOf("/");
    const alias = slash === -1 ? undefined : roots.get(locator.slice(0, slash));
    let root: string;
    let rel: string;
    if (alias !== undefined) {
      root = alias;
      rel = locator.slice(slash + 1);
    } else {
      // An unaliased locator is the whole path: its root is above the skill's folder.
      const parts = locator.split("/");
      root = parts.slice(0, -2).join("/");
      rel = parts.slice(-2).join("/");
    }
    const entry: CodexState["listed"][number] = [name, rootHash(root)];
    if (rel !== `${baseOf(name)}/SKILL.md`) entry.push(rootHash(rel));
    state.listed.push(entry);
  }
  for (const [name, listed] of chars) emit({ item: `skill:${name}`, ...listed });
};

export interface ListedInput {
  item: string;
  chars: number;
  bare: boolean;
}

/**
 * The listed skill a `SKILL.md` path names, by its root's hash. A path that is not absolute (relative,
 * `~` or `$VAR`) may also name one by a unique `<rel>` suffix.
 */
export const skillAt = (path: string, state: CodexState): string | undefined => {
  const relOf = (entry: CodexState["listed"][number]) =>
    entry[2] ?? rootHash(`${baseOf(entry[0])}/SKILL.md`);
  for (let index = path.indexOf("/", 1); index !== -1; index = path.indexOf("/", index + 1)) {
    const hash = rootHash(path.slice(0, index));
    const rest = rootHash(path.slice(index + 1));
    const found = state.listed.find((entry) => entry[1] === hash && relOf(entry) === rest);
    if (found) return found[0];
  }
  if (path.startsWith("/")) return undefined;
  const suffixes = new Set([rootHash(path)]);
  for (let index = path.indexOf("/"); index !== -1; index = path.indexOf("/", index + 1)) {
    suffixes.add(rootHash(path.slice(index + 1)));
  }
  const candidates = new Set(
    state.listed.filter((entry) => suffixes.has(relOf(entry))).map((entry) => entry[0]),
  );
  return candidates.size === 1 ? [...candidates][0] : undefined;
};

/** The listed MCP server a `mcp__…` token names: the longest listed name it starts with. */
export const serverOf = (token: string, state: CodexState): string | undefined => {
  let best: string | undefined;
  for (const server of state.servers) {
    if (
      (token === server || token.startsWith(`${server}__`)) &&
      server.length > (best?.length ?? -1)
    ) {
      best = server;
    }
  }
  return best;
};

export const toolText = (payload: Record<string, unknown>): string | undefined => {
  const value = payload.type === "custom_tool_call" ? payload.input : payload.arguments;
  return typeof value === "string" ? value : undefined;
};

/** The response items that are tool calls, by the tool name a call without a `name` counts under. */
export const CALLS: Readonly<Record<string, string | undefined>> = {
  function_call: undefined,
  custom_tool_call: undefined,
  local_shell_call: "local_shell",
  web_search_call: "web_search",
  tool_search_call: "tool_search",
};
export const isCall = (kind: string) => Object.hasOwn(CALLS, kind);
export const BUILT_IN_TOOLS = new Set([
  "apply_patch",
  "close_agent",
  "code_mode",
  CODE_TOOL,
  "exec_command",
  "grep_files",
  "js_repl",
  "js_repl_reset",
  "list_dir",
  "list_mcp_resource_templates",
  "list_mcp_resources",
  "open_image",
  "read_file",
  "read_mcp_resource",
  "request_user_input",
  "resume_agent",
  "send_input",
  "shell",
  "shell_command",
  "spawn_agent",
  "tool_search",
  "update_plan",
  "view_image",
  "wait",
  "wait_agent",
  "web",
  "web_search",
  "write_stdin",
]);
export const BUILT_IN_NAMESPACED_TOOLS = new Map([
  ["clock", new Set(["sleep"])],
  ["multi_agent_v1", new Set(["spawn_agent"])],
  ["collaboration", new Set(["spawn_agent"])],
]);
/** The tool that starts a subagent. */
export const SPAWN_AGENT = "spawn_agent";

export const isSpawnAgent = (payload: Record<string, unknown>): boolean => {
  const { name, namespace } = payload;
  return (
    name === SPAWN_AGENT &&
    (namespace === undefined ||
      namespace === null ||
      namespace === "" ||
      (typeof namespace === "string" &&
        BUILT_IN_NAMESPACED_TOOLS.get(namespace)?.has(name) === true))
  );
};
