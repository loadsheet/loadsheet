import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import {
  fetchMcpSession,
  fetchMcpToolList,
  formatMcpFindings,
  isMcpHeaderName,
  McpAuthError,
  MCP_CLIENT_LABELS,
  McpFetchError,
  mcpEndpointLabel,
  mcpReport,
  normalizeSession,
  parseMcpEndpoint,
  type McpAdvice,
  type McpAnswer,
  type McpBudget,
  type McpClient,
  type McpDiagnostic,
  type McpRefusedCall,
  type McpSampleCall,
  type McpSession,
} from "@loadsheet/mcp";
import pkg from "../package.json" with { type: "json" };
import { McpLoginError, readWithLogin } from "./mcp-login.ts";

const CLIENTS = Object.keys(MCP_CLIENT_LABELS) as McpClient[];

const usage = `loadsheet ${pkg.version}
Checks an MCP server's tools/list against what each MCP client does with it: the tools a client
leaves out, cuts, rewrites or asks the user to confirm. Then what the list costs in Claude tokens,
advice on it, and each recorded answer: its tokens, what could be removed, and advice.

Usage: loadsheet mcp <url> [options]    Read a running server over Streamable HTTP, as a client
                                        does when it connects: initialize, then every page of
                                        tools/list
       loadsheet mcp <file> [options]   Check a tools/list or a session saved as JSON: a tools
                                        array, { tools }, { initialize, tools } or a JSON-RPC
                                        response, or { initialize, tools, calls } where each
                                        call is { name, arguments, result }
       loadsheet mcp check-result --tool <name> [--tools <file>] [--json]
                                        Check one tools/call result read as JSON from stdin;
                                        \`loadsheet mcp check-result --help\`

Options:
  --call <samples.json>   With a URL: call these tools after tools/list and check each answer, in
                          memory, saving nothing. The file holds [{ "name", "arguments" }]. Only
                          tools listed with annotations.readOnlyHint true are called; every other
                          one is named as not called, with the reason
  --login                 Sign in with OAuth in your browser when the server answers 401. The
                          token stays in this process for the one read: never printed or saved
  --header "Name: value"  Send this header with every request, repeatable, such as
                          --header "Authorization: Bearer $TOKEN". Never printed
  --client <id>           Check only this client, repeatable:
                          ${CLIENTS.join(", ")}
  --copilot-studio-standard
                          Fail on Copilot Studio's standard-harness errors when checking that client
  --max-warnings <n>      Also exit 1 when there are more than <n> warnings
  --json                  Print the result as JSON: the shape loadsheet.dev's POST /api/mcp answers
  -h, --help              Print this help

Exit codes: 0 with no error diagnostics, no answer a client check warns on, and within any
--max-warnings limit; 1 on an error diagnostic, on an answer's client warning or error, or when
that limit is exceeded; 2 on invalid usage or file input; 3 when the server can't be read.
Diagnostic warnings alone pass by default; use --max-warnings 0 to fail on any. An answer's
client checks are warn at most, so a warning there fails the run. The budget, the advice and
each answer's causes are info and never fail a run.
Each code is explained at https://loadsheet.dev/docs/reference/mcp.
`;

function fail(message: string): never {
  process.stderr.write(`${message}\n\n${usage}`);
  process.exit(2);
}

export async function run(argv: string[]): Promise<void> {
  if (argv[0] === "check-result")
    return import("./mcp-check-result.ts").then((command) => command.run(argv.slice(1)));
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        header: { type: "string", multiple: true },
        login: { type: "boolean" },
        call: { type: "string" },
        client: { type: "string", multiple: true },
        "copilot-studio-standard": { type: "boolean" },
        "max-warnings": { type: "string" },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    fail((error as Error).message);
  }
  const { values, positionals } = args;
  if (values.help) {
    process.stdout.write(usage);
    return;
  }
  if (positionals.length !== 1)
    fail(`Expected one MCP server URL or tools/list file, got ${positionals.length}`);
  const target = positionals[0]!;

  const clients = values.client?.map((client) => {
    if (!CLIENTS.includes(client as McpClient))
      fail(`Unknown client ${client}; expected one of ${CLIENTS.join(", ")}`);
    return client as McpClient;
  });
  const standard = values["copilot-studio-standard"];
  if (standard && clients && !clients.includes("copilot-studio"))
    fail("--copilot-studio-standard requires Copilot Studio to be among the checked clients");
  const maxWarnings = values["max-warnings"];
  if (maxWarnings !== undefined && !/^\d+$/u.test(maxWarnings))
    fail(`--max-warnings takes a whole number, got ${maxWarnings}`);

  const isUrl = /^[a-z][a-z\d+.-]*:\/\//iu.test(target);
  if (!isUrl && values.header) fail("--header is sent to a server; a file has none");
  if (!isUrl && values.login) fail("--login signs in to a server; a file has none");
  if (!isUrl && values.call !== undefined)
    fail("--call calls a server's tools; a file records its calls in `calls`");
  const headers: Record<string, string> = {};
  for (const header of values.header ?? []) {
    const colon = header.indexOf(":");
    const name = colon === -1 ? "" : header.slice(0, colon).trim();
    if (!isMcpHeaderName(name)) fail('--header takes "Name: value" with a valid header name');
    headers[name] = header.slice(colon + 1).trim();
  }
  if (values.login && Object.keys(headers).some((name) => name.toLowerCase() === "authorization"))
    fail("--login gets its own token; drop the Authorization --header or --login");

  // Messages and output name the origin only: a path or query can hold a token.
  const endpoint = isUrl ? mcpEndpointLabel(target) : undefined;
  let list: McpSession;
  let refused: McpRefusedCall[] | undefined;
  if (isUrl) {
    if (!parseMcpEndpoint(target)) fail(`${endpoint} is not an http or https URL`);
    const samples = values.call === undefined ? undefined : await readSamples(values.call);
    const options = (extra: Record<string, string>) => ({
      headers: { ...headers, ...extra },
      clientInfo: { name: "loadsheet", version: pkg.version },
      // No Worker's subrequest budget here, so read more pages than loadsheet.dev does.
      maxPages: 100,
    });
    const read = async (
      extra: Record<string, string> = {},
    ): Promise<{ session: McpSession; refused?: McpRefusedCall[] }> => {
      if (!samples) return { session: await fetchMcpToolList(target, options(extra)) };
      // Tools do real work, so give each call and the whole read more time than a list needs.
      return fetchMcpSession(target, {
        ...options(extra),
        calls: samples,
        timeout: 30_000,
        deadline: 120_000,
      });
    };
    try {
      ({ session: list, refused } = values.login
        ? await readWithLogin(target, read)
        : await read());
    } catch (error) {
      if (error instanceof McpLoginError) {
        process.stderr.write(`${error.message}\n`);
        process.exitCode = 3;
        return;
      }
      if (error instanceof McpAuthError) {
        const instead = ["no-oauth", "no-s256", "no-registration", "issuer-mismatch"].includes(
          error.code,
        )
          ? `\nPass a token instead with --header "Authorization: Bearer $TOKEN".`
          : "";
        process.stderr.write(`Cannot sign in to ${endpoint}: ${error.message}${instead}\n`);
        process.exitCode = 3;
        return;
      }
      if (!(error instanceof McpFetchError)) throw error;
      const hint =
        (error.status === 401 || error.status === 403) && !values.login
          ? `\nThe server wants a token: sign in with --login, or pass one with --header "Authorization: Bearer $TOKEN".`
          : "";
      process.stderr.write(`Cannot read the MCP server at ${endpoint}: ${error.message}${hint}\n`);
      process.exit(3);
    }
  } else {
    let text: string;
    try {
      text = await readFile(target, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      fail(
        `Cannot read ${target}: ${code === "ENOENT" ? "no such file" : (error as Error).message}`,
      );
    }
    list = parseJson(
      text,
      (message) => fail(`${target} is not a tools/list or session: ${message}`),
      normalizeSession,
    );
  }

  const report = {
    source: isUrl ? ("url" as const) : ("json" as const),
    ...(endpoint ? { endpoint } : {}),
    ...mcpReport(list, {
      ...(clients ? { clients } : {}),
      ...(standard ? { copilotStudioStandard: true } : {}),
      ...(endpoint ? { url: endpoint } : {}),
    }),
    ...(refused ? { refused } : {}),
  };
  const errors = report.diagnostics.filter((d) => d.severity === "error").length;
  const warnings = report.diagnostics.filter((d) => d.severity === "warn").length;
  // An answer's client checks top out at warn, and a warning there means the client loses part of it.
  const answerFailures = report.answers.some((answer) =>
    answer.clientFindings.some((finding) => finding.severity !== "info"),
  );
  process.stdout.write(
    values.json
      ? `${JSON.stringify(report, null, 2)}\n`
      : renderMcpText(report, endpoint ?? target),
  );
  if (errors > 0 || answerFailures || (maxWarnings !== undefined && warnings > Number(maxWarnings)))
    process.exitCode = 1;
}

const ORDER = { error: 0, warn: 1, info: 2 } as const;
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

function renderMcpText(
  report: ReturnType<typeof mcpReport> & { refused?: McpRefusedCall[] },
  where: string,
): string {
  const name = [report.server?.name, report.server?.version].filter(Boolean).join(" ");
  const count = (severity: McpDiagnostic["severity"]) =>
    report.diagnostics.filter((d) => d.severity === severity).length;
  const lines = [
    `loadsheet@${pkg.version}: MCP server ${name ? `${name} at ` : ""}${where}, ${plural(report.toolCount, "tool")}, ${plural(report.clients.length, "client")} checked`,
    `${plural(count("error"), "error")}, ${plural(count("warn"), "warning")}, ${count("info")} info`,
  ];
  if (report.copilotStudioHarness) lines.push("Copilot Studio target: standard harness.");
  if (report.copilotStudioStandardBreaks)
    lines.push(
      "Copilot Studio's standard harness can break; use --copilot-studio-standard to fail CI on these findings.",
    );
  const sorted = [...report.diagnostics].sort(
    (a, b) => ORDER[a.severity] - ORDER[b.severity] || a.code.localeCompare(b.code),
  );
  const subject = (d: McpDiagnostic) => (d.tool === undefined ? "server" : d.tool);
  const failing = formatMcpFindings(sorted);
  if (failing) lines.push("", ...failing.split("\n"));
  const notes = sorted.filter((d) => d.severity === "info");
  if (notes.length) {
    lines.push("", "info: client behavior notes (--json has each in full)");
    for (const d of notes) lines.push(`  ${d.code} ${subject(d)}: ${d.brief}`);
  }
  if (!sorted.length) lines.push("", "No diagnostics for the selected clients.");
  lines.push(...renderBudget(report.budget));
  if (report.advice.length) {
    lines.push("", "advice on the tools list, info (--json has each pointer)");
    lines.push(...renderAdvice(report.advice, "  "));
  }
  if (report.answers.length) {
    const tokens = report.answers.reduce((sum, answer) => sum + answer.tokens, 0);
    const removable = report.answers.reduce((sum, answer) => sum + answer.removable.tokens, 0);
    lines.push(
      "",
      `answers: ${plural(report.answers.length, "call")}, ${plural(tokens, "Claude token")}, ${removable} removable (${percent(tokens ? removable / tokens : 0)})`,
    );
    for (const answer of report.answers) lines.push(...renderAnswer(answer, "  "));
  }
  if (report.refused?.length) {
    lines.push("", `not called: ${plural(report.refused.length, "sample call")}`);
    for (const call of report.refused) lines.push(`  ${call.name}: ${REFUSED[call.reason](call)}`);
  }
  return `${lines.join("\n")}\n`;
}

const REFUSED: Record<McpRefusedCall["reason"], (call: McpRefusedCall) => string> = {
  "not-listed": () => "not in tools/list",
  "not-read-only": () => "not marked read-only (annotations.readOnlyHint is not true)",
  "budget-exhausted": () => "session response byte budget exhausted",
  failed: (call) =>
    `the call failed${call.error ? ` (${call.error}${call.status ? ` ${call.status}` : ""})` : ""}`,
};

export const percent = (share: number) => `${Math.round(share * 100)}%`;

function renderBudget(budget: McpBudget): string[] {
  const lines = [
    "",
    `budget: ${plural(budget.total, "Claude token")} for the tools list at ${budget.ratio} characters a token, plus ${budget.instructions} for the instructions`,
  ];
  if (!budget.tools.length) return lines;
  const header = ["tool", "description", "input", "output", "total"];
  const rows = [...budget.tools]
    .sort((a, b) => b.total - a.total)
    .map((tool) => [
      tool.tool,
      String(tool.description),
      String(tool.inputSchema),
      String(tool.outputSchema),
      String(tool.total),
    ]);
  const widths = header.map((cell, column) =>
    Math.max(cell.length, ...rows.map((row) => row[column]!.length)),
  );
  for (const row of [header, ...rows])
    lines.push(
      `  ${row.map((cell, column) => (column ? cell.padStart(widths[column]!) : cell.padEnd(widths[column]!))).join("  ")}`.trimEnd(),
    );
  if (budget.outputSchemas)
    lines.push(
      `  output schemas: ${plural(budget.outputSchemas, "token")}, outside the total; whether clients send them to the model is unverified`,
    );
  return lines;
}

/** Advice grouped by rule and fix, each fix once above the tools it applies to. */
export function renderAdvice(advice: readonly McpAdvice[], indent: string): string[] {
  const groups = new Map<string, { advice: McpAdvice; subjects: string[] }>();
  for (const item of advice) {
    const key = JSON.stringify([item.rule, item.message, item.fix]);
    const group = groups.get(key) ?? { advice: item, subjects: [] };
    const subject = item.tool ?? "server";
    if (!group.subjects.includes(subject)) group.subjects.push(subject);
    groups.set(key, group);
  }
  return [...groups.values()].flatMap(({ advice: item, subjects }) => [
    `${indent}${item.rule} ${subjects.join(", ")}`,
    `${indent}  ${item.message}`,
    `${indent}  fix: ${item.fix}`,
  ]);
}

/** One answer's tokens, removable share, causes, advice and client findings: never a value from it. */
export function renderAnswer(answer: McpAnswer, indent: string, numbered = true): string[] {
  const lines = [
    `${indent}${answer.tool}${numbered ? ` (call ${answer.call + 1})` : ""}${answer.isError ? ", an error" : ""}: ${plural(answer.tokens, "token")}, ${answer.removable.tokens} removable (${percent(answer.removable.share)})`,
  ];
  if (answer.causes.length)
    lines.push(
      `${indent}  causes: ${[...answer.causes]
        .sort((a, b) => b.tokens - a.tokens)
        .map(
          (cause) =>
            `${cause.cause} ${cause.tokens} (${percent(cause.share)})${cause.keys?.length ? ` in ${cause.keys.join(", ")}` : ""}`,
        )
        .join("; ")}`,
    );
  for (const item of answer.advice)
    lines.push(`${indent}  ${item.rule}: ${item.message}`, `${indent}    fix: ${item.fix}`);
  const findings = formatMcpFindings(answer);
  if (findings)
    for (const line of findings.split("\n")) lines.push(line ? `${indent}  ${line}` : "");
  return lines;
}

/**
 * Parses JSON input and normalizes it, reporting a failure through `onError` without quoting the
 * input: JSON.parse's own message holds a slice of it, and a server's error text can be private.
 */
export function parseJson<T>(
  text: string,
  onError: (message: string) => never,
  normalize: (input: unknown) => T,
): T {
  let input: unknown;
  try {
    input = JSON.parse(text);
  } catch {
    onError("not valid JSON");
  }
  try {
    return normalize(input);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    onError(error.message);
  }
}

/** `--call`'s samples file: `[{ name, arguments? }]`. Errors name an entry, never its values. */
async function readSamples(path: string): Promise<McpSampleCall[]> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    fail(`Cannot read ${path}: ${code === "ENOENT" ? "no such file" : "not readable"}`);
  }
  return parseJson(
    text,
    (message) => fail(`--call ${path}: ${message}`),
    (input) => {
      if (!Array.isArray(input)) throw new TypeError("expected an array of { name, arguments }");
      return input.map((call: unknown, index) => {
        if (!isObject(call) || typeof call.name !== "string")
          throw new TypeError(`entry ${index} needs a string \`name\``);
        if (call.arguments !== undefined && !isObject(call.arguments))
          throw new TypeError(`entry ${index}'s \`arguments\` must be an object`);
        return {
          name: call.name,
          ...(call.arguments === undefined ? {} : { arguments: call.arguments }),
        };
      });
    },
  );
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
