/** A JSON Schema as an MCP server sends it. */
export type McpJsonSchema = { [keyword: string]: unknown };

/** One entry of an MCP `tools/list` result. */
export interface McpTool {
  name: string;
  title?: string;
  description?: string;
  inputSchema?: McpJsonSchema;
  outputSchema?: McpJsonSchema;
  annotations?: { [hint: string]: unknown };
  _meta?: { [key: string]: unknown };
  [field: string]: unknown;
}

/** The fields of an MCP `initialize` result the checks read. */
export interface McpInitializeResult {
  protocolVersion?: string;
  serverInfo?: { name?: string; title?: string; version?: string; [field: string]: unknown };
  instructions?: string;
  [field: string]: unknown;
}

/** What a client sees when it connects: the `initialize` result and every page of `tools/list`. */
export interface McpToolList {
  initialize?: McpInitializeResult;
  tools: McpTool[];
}

/** One `tools/call` a client made: the tool's name, the arguments it sent, and what came back. */
export interface McpCall {
  name: string;
  arguments?: { [argument: string]: unknown };
  result: McpToolResult;
}

/** A recorded session: what a client saw when it connected, and the calls it made. */
export type McpSession = McpToolList & { calls?: McpCall[] };

/** One item of a `tools/call` result's `content`. */
export interface McpContentItem {
  type: string;
  text?: string;
  [field: string]: unknown;
}

/** An MCP `tools/call` result. */
export interface McpToolResult {
  content?: McpContentItem[];
  structuredContent?: unknown;
  isError?: boolean;
  _meta?: { [key: string]: unknown };
  [field: string]: unknown;
}

export type McpClient =
  | "claude-code"
  | "claude"
  | "claude-directory"
  | "chatgpt"
  | "codex"
  | "cursor"
  | "vscode"
  | "gemini-cli"
  | "copilot-studio";

/**
 * The ways one client runs MCP tools, when a rule holds in only one of them. Codex calls tools
 * directly or from a code-mode script, Copilot Studio runs its standard or the Microsoft Copilot
 * harness, and Cursor has a CLI and an IDE.
 */
export interface McpClientVariants {
  codex: "direct-calls" | "code-mode";
  "copilot-studio": "standard-harness" | "copilot-harness";
  cursor: "cli" | "ide";
}

export type McpVariant = McpClientVariants[keyof McpClientVariants];

/** What a real client did with a rule's fixture, on one day and version. */
export interface McpObservation {
  /** The rule id, whose prefix names the client. */
  rule: string;
  /** Set when the client was tested in one of its variants. */
  variant?: McpVariant;
  /** The client's version, or the month tested for a product without one. */
  version: string;
  /** The day of the test, as an ISO date. */
  date: string;
  /** `confirmed`: the client did what the rule says. `not-reproduced`: it didn't, in that test. */
  outcome: "confirmed" | "not-reproduced";
  /** What happened, in one sentence. */
  note: string;
  /** A short excerpt of what the client sent or showed. */
  evidence: string;
}

export interface McpSource {
  /** An https permalink or docs anchor. */
  url: string;
  /** The day the source was read, as an ISO date. */
  checked: string;
  /** Verbatim from the source. */
  quote: string;
  kind: "docs" | "source" | "forum";
}

/**
 * What the client does to the tool: leaves it out, cuts it, renames or reshapes it, drops part of
 * it, holds it for review, or changes what reaches the model's context.
 */
export type McpEffect = "excluded" | "truncated" | "rewritten" | "stripped" | "review" | "context";

export interface McpMeasurement {
  value: number;
  limit: number;
  unit: "characters" | "bytes" | "tools" | "tokens";
}

export interface McpFinding {
  client: McpClient;
  /** Stable id, such as `claude-code/tool-name-length`. */
  rule: string;
  /** The client variant the rule applies to, independent of any observation. */
  variant?: McpVariant;
  effect: McpEffect;
  /** `error`: the client leaves the tool out or the request fails. `warn`: content is lost. `info`: the client rewrites something. */
  severity: "error" | "warn" | "info";
  /** Severity on Copilot Studio's standard harness, when the finding is specific to it. */
  standardHarnessSeverity?: McpFinding["severity"];
  /** `medium` when the consequence is inferred or the source is a forum answer. */
  confidence: "high" | "medium";
  /** Absent for server-level findings, such as instructions or tool count. */
  tool?: string;
  /** JSON Pointer inside the tool or result, such as `/inputSchema/properties/limit`. */
  pointer?: string;
  /** All affected JSON Pointers when a single finding groups multiple locations. */
  affectedPointers?: readonly string[];
  /** What the client does, in one sentence. */
  message: string;
  fix: string;
  source: McpSource;
  measured?: McpMeasurement;
  /** `observed` when a real client was seen doing it (`mcpObservations`), else `documented` by the source. */
  evidence: "observed" | "documented";
  /** The latest test that confirmed it, when `evidence` is `observed`. */
  observed?: { version: string; date: string; variant?: McpVariant };
}

/** What a rule's `check` returns for each problem it finds; the rule supplies the rest of the finding. */
export interface McpRuleHit {
  message: string;
  fix: string;
  pointer?: string;
  affectedPointers?: readonly string[];
  measured?: McpMeasurement;
  /** Overrides the rule's confidence for this hit. */
  confidence?: McpFinding["confidence"];
}

export type McpRuleHits = McpRuleHit | McpRuleHit[] | undefined;

export interface McpListContext {
  /** The name the user gives the server in the client's config, when known. */
  serverName?: string;
  initialize?: McpInitializeResult;
}

export interface McpResultContext {
  /** The called tool's `tools/list` entry, for limits a tool declares, such as `_meta["anthropic/maxResultSizeChars"]`. */
  tool?: McpTool;
}

interface McpRuleBase {
  client: McpClient;
  rule: string;
  effect: McpEffect;
  severity: McpFinding["severity"];
  confidence: McpFinding["confidence"];
  source: McpSource;
  /** Set when the rule holds only in this variant of its client. */
  variant?: McpVariant;
}

/** Checks one tool of a `tools/list` result. */
export interface McpToolRule extends McpRuleBase {
  scope: "tool";
  check(tool: McpTool, context: McpListContext): McpRuleHits;
}

/** Checks the whole server: its `initialize` result and every tool together. */
export interface McpServerRule extends McpRuleBase {
  scope: "server";
  check(list: McpToolList, context: McpListContext): McpRuleHits;
}

/** Checks one `tools/call` result. */
export interface McpResultRule extends McpRuleBase {
  scope: "result";
  check(result: McpToolResult, context: McpResultContext): McpRuleHits;
}

export type McpClientRule = McpToolRule | McpServerRule | McpResultRule;

/** The Diagnostic Codes a `tools/list` can raise. MCP0004 needs the server's source, so it isn't one. */
export type McpCode =
  | "MCP0001"
  | "MCP0002"
  | "MCP0003"
  | "MCP0005"
  | "MCP0006"
  | "MCP0007"
  | "MCP0008"
  | "MCP0009"
  | "MCP0010";

/**
 * One coded finding of `checkMcpToolList`, as Doctor's MCP Rule Pack reports it for a server's
 * `tools/list`: one per code and tool, backed by the client findings in `findings`.
 */
export interface McpDiagnostic {
  code: McpCode;
  /** The Doctor Rule that reports this code, such as `mcp/tools/require-safety-hint`. */
  ruleId: string;
  severity: McpFinding["severity"];
  /** `medium` when any client finding behind it is inferred. */
  confidence: McpFinding["confidence"];
  /** Absent for server-level findings, such as missing instructions. */
  tool?: string;
  /** The clients behind `findings`, in their order. */
  clients: McpClient[];
  /** Why it matters, naming the tool, the server, and each client. */
  message: string;
  fix: string;
  /** One line for a list, such as `limit.minimum dropped in Codex and VS Code`. */
  brief: string;
  /** Empty for MCP0003 and MCP0010 when no client limit backs them. */
  findings: McpFinding[];
}

/** Characters and the Claude tokens they cost. */
export interface McpAmount {
  chars: number;
  tokens: number;
}

/**
 * Advice from a loadsheet rule (`list/*` on the tools list, `answer/*` on a call), at info. It
 * holds counts, rule ids, schema pointers and identifier-like key names, never a value the server
 * or the client sent.
 */
export interface McpAdvice {
  /** Stable id, such as `list/description-no-when` or `answer/raw-http-error`. */
  rule: string;
  severity: "info";
  /** Absent for server-level advice, such as missing instructions. */
  tool?: string;
  /** JSON Pointer inside the tool or the answer, such as `/outputSchema/properties/page`. */
  pointer?: string;
  /** What is wrong, in one sentence. */
  message: string;
  fix: string;
  /** Key names the advice is about; only identifier-like ones, see `reportableKeys`. */
  keys?: string[];
  /** How many places it found, when it groups several. */
  count?: number;
  /** The HTTP status of a raw HTTP error. */
  status?: number;
}

/** What one cause adds to an answer, measured on its own. */
export interface McpAnswerCause {
  /** Such as `indent`, `null` or `dotted-prefix`. */
  cause: string;
  chars: number;
  tokens: number;
  /** `tokens` over the answer's tokens. */
  share: number;
  /** How many places the cause appears. */
  count: number;
  /** Identifier-like key names it appears under, see `reportableKeys`. */
  keys?: string[];
}

/** What every answer rule receives besides the call. */
export interface McpAnswerContext {
  /** The called tool's `tools/list` entry, when the session lists it. */
  tool?: McpTool;
  /** Every listed tool; absent when only the answer is known, which skips the rules that need the list. */
  tools?: readonly McpTool[];
}

/** One call's answer, checked: its size, what it could lose, and what clients do with it. */
export interface McpAnswer {
  tool: string;
  /** The call's index in the session's `calls`. */
  call: number;
  isError: boolean;
  /** The text the model reads, or the structured content when there is no text. */
  chars: number;
  /** `chars` in Claude tokens at `MCP_CHARS_PER_TOKEN.answer`. */
  tokens: number;
  /** Each cause measured on its own, so they can overlap. */
  causes: McpAnswerCause[];
  /** What every cause removes together, applied in sequence; never the sum of `causes`. */
  removable: McpAmount & { share: number };
  /** The `answer/*` rules' advice. */
  advice: McpAdvice[];
  /** What each client does with this result: `checkMcpToolResult`. */
  clientFindings: McpFinding[];
}

/** One tool's share of the `tools/list` budget, in Claude tokens. */
export interface McpBudgetTool {
  tool: string;
  description: number;
  inputSchema: number;
  outputSchema: number;
  /** The whole tool entry without its output schema. */
  total: number;
}

/** What a server's `initialize` and `tools/list` cost in Claude tokens before any call. */
export interface McpBudget {
  /** Characters per Claude token used for every number here. */
  ratio: number;
  /** The `initialize` instructions. */
  instructions: number;
  tools: McpBudgetTool[];
  /** Every tool entry together, without output schemas; instructions are counted apart. */
  total: number;
  /** Every output schema together; whether clients forward them is unverified. */
  outputSchemas: number;
}
