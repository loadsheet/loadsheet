import { answerChars } from "./answers/answer.ts";
import { answerCauses } from "./answers/causes.ts";
import { answerErrorAdvice } from "./answers/errors.ts";
import { answerMismatchAdvice } from "./answers/mismatch.ts";
import { mcpBudget } from "./budget.ts";
import { listAdvice } from "./list-rules.ts";
import { checkMcpToolResult } from "./result.ts";
import { claudeTokens, MCP_CHARS_PER_TOKEN } from "./tokens.ts";
import { checkMcpToolList, MCP_CLIENT_LABELS } from "./tool-list.ts";
import type {
  McpAdvice,
  McpAnswer,
  McpAnswerContext,
  McpBudget,
  McpCall,
  McpClient,
  McpCode,
  McpDiagnostic,
  McpFinding,
  McpSession,
} from "./types.ts";

export type McpCellStatus = "ok" | "info" | "warn" | "error";

/** What one client does to one tool, or to the server as a whole. */
export interface McpMatrixCell {
  status: McpCellStatus;
  codes: McpCode[];
}

/**
 * `checkMcpToolList`'s diagnostics for one server, with the server, its size and a client-by-tool
 * matrix, then loadsheet's own advice: the token budget, the `list/*` rules and each call's answer.
 */
export interface McpReport {
  /** The server's `initialize` result, when the list had one. */
  server?: { name?: string; version?: string; protocolVersion?: string };
  toolCount: number;
  clients: { id: McpClient; label: string }[];
  diagnostics: McpDiagnostic[];
  /** The targeted harness, when Copilot Studio was explicitly scoped to the standard harness. */
  copilotStudioHarness?: "standard";
  /** An unscoped report found a break specific to Copilot Studio's standard harness. */
  copilotStudioStandardBreaks?: true;
  /** Per client: what happens to the server as a whole (instructions, tool count), then to each tool, in list order. */
  matrix: {
    server: Record<string, McpMatrixCell>;
    tools: { tool: string; clients: Record<string, McpMatrixCell> }[];
  };
  /** What `initialize` and `tools/list` cost in Claude tokens. */
  budget: McpBudget;
  /** The `list/*` rules' advice on the tools list. */
  advice: McpAdvice[];
  /** One per entry of the session's `calls`, in order; empty without calls. */
  answers: McpAnswer[];
}

export interface McpReportOptions {
  /** The clients to check. @default every client */
  clients?: McpClient[];
  /** Check Copilot Studio specifically on its standard harness. */
  copilotStudioStandard?: boolean;
  /** The endpoint the list was read from, which the diagnostics' messages name. */
  url?: string;
}

const CLIENTS = Object.keys(MCP_CLIENT_LABELS) as McpClient[];
const RANK: Record<McpCellStatus, number> = { ok: 0, info: 1, warn: 2, error: 3 };

/**
 * Checks a server's `tools/list`, and each recorded call's answer when the session has calls, and
 * lays the result out per client: what loadsheet.dev and `loadsheet mcp` print.
 */
export function mcpReport(list: McpSession, options: McpReportOptions = {}): McpReport {
  const diagnostics = checkMcpToolList(list, {
    ...(options.clients ? { clients: options.clients } : {}),
    ...(options.copilotStudioStandard ? { copilotStudioStandard: true } : {}),
    ...(options.url ? { url: options.url } : {}),
  });
  const ids = options.clients ?? CLIENTS;
  const standard = options.copilotStudioStandard && ids.includes("copilot-studio");
  const standardBreaks =
    !standard &&
    diagnostics.some((diagnostic) =>
      diagnostic.findings.some((finding) => finding.standardHarnessSeverity === "error"),
    );
  const row = () =>
    Object.fromEntries(ids.map((id) => [id, { status: "ok", codes: [] }])) as Record<
      string,
      McpMatrixCell
    >;
  const server = row();
  const tools = new Map(list.tools.map((tool) => [tool.name, row()]));
  const byName = new Map(list.tools.map((tool) => [tool.name, tool]));
  for (const diagnostic of diagnostics) {
    const cells = diagnostic.tool === undefined ? server : tools.get(diagnostic.tool);
    if (!cells) continue;
    for (const finding of backing(diagnostic))
      mark(cells[finding.client], diagnostic.code, finding.severity);
  }
  const info = list.initialize;
  const serverInfo = {
    ...(typeof info?.serverInfo?.name === "string" ? { name: info.serverInfo.name } : {}),
    ...(typeof info?.serverInfo?.version === "string" ? { version: info.serverInfo.version } : {}),
    ...(typeof info?.protocolVersion === "string" ? { protocolVersion: info.protocolVersion } : {}),
  };
  return {
    ...(Object.keys(serverInfo).length ? { server: serverInfo } : {}),
    toolCount: list.tools.length,
    clients: ids.map((id) => ({ id, label: MCP_CLIENT_LABELS[id] })),
    diagnostics,
    ...(standard ? { copilotStudioHarness: "standard" } : {}),
    ...(standardBreaks ? { copilotStudioStandardBreaks: true } : {}),
    matrix: { server, tools: [...tools].map(([tool, cells]) => ({ tool, clients: cells })) },
    budget: mcpBudget(list),
    advice: listAdvice(list),
    answers: (list.calls ?? []).map((call, index) => {
      const tool = byName.get(call.name);
      return checkMcpAnswer(
        call,
        { ...(tool ? { tool } : {}), tools: list.tools },
        { index, ...(options.clients ? { clients: options.clients } : {}) },
      );
    }),
  };
}

export interface CheckMcpAnswerOptions {
  /** The call's index in its session's `calls`. @default 0 */
  index?: number;
  /** The clients to check the result against. @default every client */
  clients?: readonly McpClient[];
}

/**
 * Checks one call's answer: its size, its causes, the `answer/*` advice and what each client does
 * with it. `mcpReport` runs it on each call of a session; without `context.tools`, the rules that
 * need the tools list, such as the UUID cause, are skipped.
 */
export function checkMcpAnswer(
  call: McpCall,
  context: McpAnswerContext = {},
  { index = 0, clients }: CheckMcpAnswerOptions = {},
): McpAnswer {
  const chars = answerChars(call.result);
  const tokens = claudeTokens(chars, MCP_CHARS_PER_TOKEN.answer);
  const { causes, removable } = answerCauses(call, context);
  return {
    tool: call.name,
    call: index,
    isError: call.result.isError === true,
    chars,
    tokens,
    causes,
    removable: { ...removable, share: tokens ? removable.tokens / tokens : 0 },
    advice: [...answerErrorAdvice(call, context), ...answerMismatchAdvice(call, context)],
    clientFindings: checkMcpToolResult(call.result, {
      ...(clients ? { clients } : {}),
      ...(context.tool ? { tool: context.tool } : {}),
    }),
  };
}

/** Where a Diagnostic Code is documented. */
export function mcpDocsUrl(code: string): string {
  return `https://loadsheet.dev/docs/reference/mcp#${code.toLowerCase()}`;
}

/** A diagnostic's client findings; MCP0003 and MCP0010 can have none, and then count against each client they name. */
function backing(diagnostic: McpDiagnostic): Pick<McpFinding, "client" | "severity">[] {
  if (diagnostic.findings.length) return diagnostic.findings;
  return diagnostic.clients.map((client) => ({ client, severity: diagnostic.severity }));
}

function mark(cell: McpMatrixCell | undefined, code: McpCode, severity: McpFinding["severity"]) {
  if (!cell) return;
  if (RANK[severity] > RANK[cell.status]) cell.status = severity;
  if (!cell.codes.includes(code)) cell.codes.push(code);
}
