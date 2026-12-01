import { mcpDocsUrl, type McpReport } from "./report.ts";
import type { McpAdvice, McpAnswer, McpDiagnostic, McpFinding } from "./types.ts";

export type McpSeverity = McpFinding["severity"];

export interface FormatMcpFindingsOptions {
  /** The lowest severity to print. @default "warn", what a test should fail on */
  severity?: McpSeverity;
}

const RANK: Record<McpSeverity, number> = { info: 0, warn: 1, error: 2 };

type Item = McpFinding | McpDiagnostic | McpAdvice;

/**
 * Prints findings as text for a test's failure message: one block per finding, the worst first,
 * each with its severity, rule or code, tool, message and fix. Takes what `checkMcpToolResult`,
 * `checkMcpClientLimits` or `checkMcpToolList` return, one `checkMcpAnswer`, or a whole
 * `mcpReport`. Returns an empty string when nothing reaches `severity`, so
 * `expect(formatMcpFindings(findings)).toBe("")` fails with the findings as its diff.
 */
export function formatMcpFindings(
  input: McpReport | McpAnswer | readonly Item[],
  { severity = "warn" }: FormatMcpFindingsOptions = {},
): string {
  const entries: { item: Item; subject?: string }[] = isReport(input)
    ? [
        ...input.diagnostics.map((item) => ({ item })),
        ...input.advice.map((item) => ({ item })),
        ...input.answers.flatMap((answer) => answerEntries(answer, true)),
      ]
    : isAnswer(input)
      ? answerEntries(input, false)
      : input.map((item) => ({ item }));
  return entries
    .filter(({ item }) => RANK[item.severity] >= RANK[severity])
    .sort((a, b) => RANK[b.item.severity] - RANK[a.item.severity])
    .map(({ item, subject }) => block(item, subject ?? item.tool).join("\n"))
    .join("\n\n");
}

function isReport(input: McpReport | McpAnswer | readonly Item[]): input is McpReport {
  return !Array.isArray(input) && "diagnostics" in input;
}

function isAnswer(input: McpReport | McpAnswer | readonly Item[]): input is McpAnswer {
  return !Array.isArray(input) && "clientFindings" in input;
}

function answerEntries(answer: McpAnswer, numbered: boolean) {
  const subject = numbered ? `${answer.tool} (call ${answer.call + 1})` : answer.tool;
  return [...answer.clientFindings, ...answer.advice].map((item) => ({ item, subject }));
}

// A client finding without a tool can be a server-level one or a result checked without its tool,
// so it names no subject; a diagnostic or advice without one is about the server.
function block(item: Item, subject: string | undefined): string[] {
  if ("code" in item)
    return [
      `${item.severity} ${item.code} ${subject ?? "server"}`,
      `  ${item.message}`,
      `  fix: ${item.fix}`,
      `  docs: ${mcpDocsUrl(item.code)}`,
    ];
  const at = item.pointer ? ` at ${item.pointer}` : "";
  const about = subject ?? ("source" in item ? undefined : "server");
  return [
    `${[item.severity, item.rule, about].filter(Boolean).join(" ")}${at}`,
    `  ${item.message}`,
    `  fix: ${item.fix}`,
    ...("source" in item ? [`  source: ${item.source.url}`] : []),
  ];
}
