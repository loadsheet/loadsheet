// `loadsheet mcp check-result`: checks one tools/call result piped on stdin, such as an answer an
// agent just got, without a server or a session file.
import { readFile } from "node:fs/promises";
import { text as readStream } from "node:stream/consumers";
import { parseArgs } from "node:util";
import {
  checkMcpAnswer,
  MCP_CLIENT_LABELS,
  normalizeToolList,
  normalizeToolResult,
  type McpAnswerContext,
  type McpClient,
} from "@loadsheet/mcp";
import pkg from "../package.json" with { type: "json" };
import { parseJson, renderAnswer } from "./mcp.ts";

const CLIENTS = Object.keys(MCP_CLIENT_LABELS) as McpClient[];

const usage = `loadsheet ${pkg.version}
Checks one MCP tools/call result read as JSON from stdin: its size in Claude tokens, what could be
removed from it, advice on it, and what each client does with it. It prints no value from it.

Usage: loadsheet mcp check-result --tool <name> [options] < result.json
                          stdin holds a tools/call result or the JSON-RPC response carrying it

Options:
  --tool <name>           The tool that answered
  --tools <file>          The server's tools/list as JSON (what \`loadsheet mcp <file>\` reads), for
                          the tool's output schema and limits and the checks that need every tool,
                          such as whether a UUID can be sent back. Without it, those are skipped
  --client <id>           Check only this client, repeatable:
                          ${CLIENTS.join(", ")}
  --json                  Print the check as JSON: one entry of \`loadsheet mcp --json\`'s answers
  -h, --help              Print this help

Exit codes: 0 when no client check warns on the result, 1 when one does (a client cuts it, saves
it to a file or drops part of it), and 2 on invalid usage or input. Causes and advice are info and
never fail it.
`;

function fail(message: string): never {
  process.stderr.write(`${message}\n\n${usage}`);
  process.exit(2);
}

export async function run(argv: string[]): Promise<void> {
  let args;
  try {
    args = parseArgs({
      args: argv,
      options: {
        tool: { type: "string" },
        tools: { type: "string" },
        client: { type: "string", multiple: true },
        json: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    fail((error as Error).message);
  }
  const { values } = args;
  if (values.help) {
    process.stdout.write(usage);
    return;
  }
  const name = values.tool;
  if (!name) fail("--tool names the tool that answered");
  const clients = values.client?.map((client) => {
    if (!CLIENTS.includes(client as McpClient))
      fail(`Unknown client ${client}; expected one of ${CLIENTS.join(", ")}`);
    return client as McpClient;
  });
  if (process.stdin.isTTY) fail("Pipe one tools/call result as JSON on stdin");

  let context: McpAnswerContext = {};
  if (values.tools !== undefined) {
    const path = values.tools;
    let text: string;
    try {
      text = await readFile(path, "utf8");
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      fail(`Cannot read ${path}: ${code === "ENOENT" ? "no such file" : "not readable"}`);
    }
    const { tools } = parseJson(
      text,
      (message) => fail(`--tools ${path} is not a tools/list: ${message}`),
      normalizeToolList,
    );
    const tool = tools.find((entry) => entry.name === name);
    context = { ...(tool ? { tool } : {}), tools };
  }
  const result = parseJson(
    await readStream(process.stdin),
    (message) => fail(`stdin is not a tools/call result: ${message}`),
    normalizeToolResult,
  );
  const answer = checkMcpAnswer({ name, result }, context, clients ? { clients } : {});
  if (answer.clientFindings.some((finding) => finding.severity !== "info")) process.exitCode = 1;
  if (values.json) {
    process.stdout.write(`${JSON.stringify(answer, null, 2)}\n`);
    return;
  }
  const lines = [
    `loadsheet@${pkg.version}: answer of ${name}${context.tools ? "" : ", checked without the tools list"}`,
  ];
  if (context.tools && !context.tool) lines.push(`${name} is not in ${values.tools}.`);
  lines.push(...renderAnswer(answer, "", false));
  if (!answer.causes.length && !answer.advice.length && !answer.clientFindings.length)
    lines.push("Nothing to remove and no advice.");
  process.stdout.write(`${lines.join("\n")}\n`);
}
