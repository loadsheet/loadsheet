import type {
  McpClient,
  McpInitializeResult,
  McpTool,
  McpToolList,
  McpToolResult,
} from "./types.ts";

/** Ends every text a client might cut, so a tester sees whether the end arrived. */
export const MCP_FIXTURE_SENTINEL = "LOADSHEET_SENTINEL_END";
/** Sits in the middle of long results, for clients that keep only the head and the tail. */
export const MCP_FIXTURE_MIDDLE = "LOADSHEET_SENTINEL_MIDDLE";
/** What every fixture server announces. VS Code builds tool ids from it, so it stays the same. */
export const MCP_FIXTURE_SERVER_INFO = { name: "loadsheet-fixture", version: "1" } as const;

/** What one fixture server answers. */
export interface McpFixtureServer {
  initialize: McpInitializeResult;
  tools: McpTool[];
  /** The tool to ask a client to call: `probe_<rule>`, unless the rule is about the name itself. */
  probe: string;
  /** What `tools/call` on the probe returns. Without it, every call echoes `{ tool, arguments }`. */
  result?: McpToolResult;
}

export interface McpFixtureOptions {
  /** The name the user gives the server in the client's config. */
  serverName?: string;
  /** The called tool's `tools/list` entry, for result rules. */
  tool?: McpTool;
}

export interface McpRuleFixture {
  rule: string;
  client: McpClient;
  /** The smallest input that trips the rule: a tool, a tools/list, or a tools/call result. */
  fail: McpTool | McpToolList | McpToolResult;
  /** The nearest input that doesn't. */
  pass: McpTool | McpToolList | McpToolResult;
  options?: McpFixtureOptions;
  /** What `/api/fixtures/mcp/<rule>` serves: `probe_control` beside a probe with the problem. */
  server: McpFixtureServer;
}

// The smallest cases, for the rule tests.

const object = (properties: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  type: "object",
  properties,
  ...extra,
});
const tool = (fields: Partial<McpTool> = {}): McpTool => ({
  name: "search",
  description: "Search the docs.",
  inputSchema: object(),
  ...fields,
});
const named = (length: number) => tool({ name: "t".repeat(length) });
const schema = (inputSchema: Record<string, unknown>) => tool({ inputSchema });
const tools = (count: number) =>
  Array.from({ length: count }, (_, index) => tool({ name: `tool_${index}` }));
const text = (length: number, fields: Partial<McpToolResult> = {}): McpToolResult => ({
  content: [{ type: "text", text: "x".repeat(length) }],
  ...fields,
});

// The served probes.

/** `head`, then filler, then the sentinel, `length` characters in all; `middle` puts a marker halfway. */
function filled(head: string, length: number, middle = false): string {
  const tail = ` ${MCP_FIXTURE_SENTINEL}`;
  const fill = length - head.length - tail.length;
  if (!middle) return head + ".".repeat(fill) + tail;
  const marker = ` ${MCP_FIXTURE_MIDDLE} `;
  const before = Math.floor((fill - marker.length) / 2);
  return head + ".".repeat(before) + marker + ".".repeat(fill - marker.length - before) + tail;
}

/** A tool name of exactly `length` characters that starts with `head`. */
const longName = (head: string, length: number) =>
  head + "x".repeat(length - head.length - 4) + "_end";

const x = { type: "integer", description: "Pass 1." };
const input = (properties: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
  type: "object",
  properties: { x, ...properties },
  required: ["x"],
  ...extra,
});
const CALL = "Call me with x=1.";

function probe(name: string, fields: Partial<McpTool> = {}): McpTool {
  const title = name.replace(/^probe_/, "Probe ").replaceAll("_", " ");
  return {
    name,
    description: CALL,
    inputSchema: input(),
    annotations: { title: title.length > 60 ? "Probe name length" : title, readOnlyHint: true },
    ...fields,
  };
}

const control = probe("probe_control", {
  description: `${CALL} The control: a clean schema every client should load unchanged.`,
});

const instructions = (subject: string) =>
  `A loadsheet fixture for ${subject}. Call probe_control and the other probe with x=1 and compare what comes back.`;

/** The control server: one clean tool that no client rule reports. */
export const mcpControlFixture: McpFixtureServer = {
  initialize: { serverInfo: { ...MCP_FIXTURE_SERVER_INFO }, instructions: instructions("control") },
  tools: [control],
  probe: control.name,
};

interface Served {
  /** Defaults to `probe_<rule>` with dashes as underscores. */
  name?: string;
  probe?: Partial<McpTool>;
  /** `false` leaves `instructions` out of `initialize`. */
  instructions?: string | false;
  /** Tools after the probe, for server rules that count them. */
  more?: McpTool[];
  result?: McpToolResult;
}

interface Definition extends Omit<McpRuleFixture, "rule" | "client" | "server"> {
  served: Served;
}

const textResult = (length: number, fields: Partial<McpToolResult> = {}): McpToolResult => ({
  content: [{ type: "text", text: filled("The probe's result.", length, true) }],
  ...fields,
});

const hiddenText: McpToolResult = {
  content: [
    { type: "text", text: `Text content that structuredContent replaces. ${MCP_FIXTURE_SENTINEL}` },
  ],
  structuredContent: { from: "structuredContent", sentinel: "LOADSHEET_SENTINEL_STRUCTURED" },
};

const definitions: Record<string, Definition> = {
  "claude-code/tool-name-length": {
    fail: named(121),
    pass: named(120),
    served: { name: longName("probe_tool_name_length_", 121) },
  },
  "claude-code/property-name": {
    fail: schema(object({ "page size": { type: "integer" } })),
    pass: schema(object({ "page_size.v-1": { type: "integer" } })),
    served: {
      probe: {
        inputSchema: input({ "page size": { type: "integer", description: "Leave out." } }),
      },
    },
  },
  "claude-code/schema-draft-2020-12": {
    fail: schema(object({ pair: { type: "array", items: [{ type: "string" }] } })),
    pass: schema(object({ pair: { type: "array", prefixItems: [{ type: "string" }] } })),
    served: {
      probe: {
        inputSchema: input({
          pair: { type: "array", items: [{ type: "string" }], description: "Leave out." },
        }),
      },
    },
  },
  "claude-code/root-combinator-without-type": {
    fail: schema({ oneOf: [object({ a: { type: "string" } }), object({ b: { type: "number" } })] }),
    pass: schema(object({}, { anyOf: [{ required: ["a"] }, { required: ["b"] }] })),
    served: {
      probe: {
        inputSchema: {
          oneOf: [input(), object({ y: { type: "integer" } }, { required: ["y"] })],
        },
      },
    },
  },
  "claude-code/root-combinator": {
    fail: schema(object({}, { anyOf: [{ required: ["a"] }, { required: ["b"] }] })),
    pass: schema(object({ a: { anyOf: [{ type: "string" }, { type: "number" }] } })),
    served: {
      probe: {
        inputSchema: input(
          { y: { type: "integer", description: "Leave out." } },
          { anyOf: [{ required: ["x"] }, { required: ["y"] }] },
        ),
      },
    },
  },
  "claude-code/description-length": {
    fail: tool({ description: "d".repeat(4_097) }),
    pass: tool({ description: "d".repeat(4_096) }),
    served: {
      probe: { description: filled(`${CALL} This description is 4,097 characters long.`, 4_097) },
    },
  },
  "claude-code/instructions-length": {
    fail: { initialize: { instructions: "i".repeat(4_097) }, tools: [tool()] },
    pass: { initialize: { instructions: "i".repeat(4_096) }, tools: [tool()] },
    served: {
      instructions: filled(
        `${instructions("claude-code/instructions-length")} These instructions are 4,097 characters long.`,
        4_097,
      ),
    },
  },
  "claude-code/missing-instructions": {
    fail: { initialize: { serverInfo: { name: "docs" } }, tools: [tool()] },
    pass: { initialize: { instructions: "Search the docs." }, tools: [tool()] },
    served: { instructions: false },
  },
  "claude-code/result-saved-to-file": {
    fail: text(50_001),
    pass: text(50_000),
    // Over 50,000 characters the token warning fires too, so the probe lowers the limit to 20,000.
    served: {
      probe: { _meta: { "anthropic/maxResultSizeChars": 20_000 } },
      result: textResult(30_000),
    },
  },
  "claude-code/error-result-truncated": {
    fail: text(11_025, { isError: true }),
    pass: text(11_024, { isError: true }),
    served: { result: textResult(20_000, { isError: true }) },
  },
  "claude-code/result-token-warning": {
    fail: text(40_002),
    pass: text(40_001),
    served: { result: textResult(45_000) },
  },
  "claude/result-size": {
    fail: text(150_001),
    pass: text(150_000),
    served: { result: textResult(160_000) },
  },
  "claude-directory/tool-name-length": {
    fail: named(65),
    pass: named(64),
    served: { name: longName("probe_tool_name_length_", 65) },
  },
  "claude-directory/missing-title": {
    fail: tool(),
    pass: tool({ annotations: { title: "Search docs" } }),
    served: { probe: { annotations: { readOnlyHint: true } } },
  },
  "claude-directory/missing-hint": {
    fail: tool({ annotations: { readOnlyHint: false, destructiveHint: false } }),
    pass: tool({ annotations: { destructiveHint: true } }),
    served: { probe: { annotations: { title: "Probe missing hint" } } },
  },
  "chatgpt/missing-read-only-hint": {
    fail: tool({ annotations: { destructiveHint: false } }),
    pass: tool({ annotations: { readOnlyHint: true } }),
    served: { probe: { annotations: { title: "Probe missing read-only hint" } } },
  },
  "codex/schema-size": {
    fail: schema(
      object(
        Object.fromEntries(
          Array.from({ length: 50 }, (_, index) => [
            `field_${index}`,
            { type: "string", description: "x".repeat(100) },
          ]),
        ),
      ),
    ),
    pass: schema(object({ query: { type: "string", description: "x".repeat(100) } })),
    served: {
      probe: {
        inputSchema: input(
          Object.fromEntries(
            Array.from({ length: 50 }, (_, index) => [
              `field_${index}`,
              { type: "string", description: filled(`Leave out field ${index}.`, 100) },
            ]),
          ),
        ),
      },
    },
  },
  "codex/dropped-constraints": {
    fail: schema(object({ limit: { type: "integer", maximum: 100 } })),
    pass: schema(object({ limit: { type: "integer", maximum: 100, description: "At most 100." } })),
    served: { probe: { inputSchema: input({ x: { ...x, maximum: 100 } }) } },
  },
  "codex/name-characters": {
    fail: tool({ name: "search.docs" }),
    pass: tool({ name: "search_docs" }),
    served: { name: "probe.name_characters" },
  },
  "codex/name-length": {
    fail: named(121),
    pass: named(120),
    served: { name: longName("probe_name_length_", 121) },
  },
  "codex/structured-content-replaces-text": {
    fail: { content: [{ type: "text", text: "Found 2 pages." }], structuredContent: { count: 2 } },
    pass: { content: [{ type: "text", text: '{"count":2}' }], structuredContent: { count: 2 } },
    served: { result: hiddenText },
  },
  "cursor/name-length": {
    fail: named(60),
    pass: named(59),
    served: { name: longName("probe_name_length_", 60) },
  },
  "cursor/structured-content-without-content": {
    fail: { content: [], structuredContent: { count: 2 } },
    pass: { content: [{ type: "text", text: '{"count":2}' }], structuredContent: { count: 2 } },
    served: {
      result: {
        content: [],
        structuredContent: { from: "structuredContent", sentinel: MCP_FIXTURE_SENTINEL },
      },
    },
  },
  "vscode/schema-draft-07": {
    fail: schema(object({}, { required: "query" })),
    pass: schema(object({ query: { type: "string" } }, { required: ["query"] })),
    served: { probe: { inputSchema: input({}, { required: "x" }) } },
  },
  "vscode/root-combinator": {
    fail: schema(object({}, { not: { required: ["a"] } })),
    pass: schema(object({ a: { not: { type: "null" } } })),
    served: {
      probe: {
        inputSchema: input(
          { y: { type: "integer", description: "Leave out." } },
          { not: { required: ["y"] } },
        ),
      },
    },
  },
  "vscode/missing-description": {
    fail: tool({ description: undefined }),
    pass: tool(),
    served: {
      probe: {
        description: undefined,
        inputSchema: input({ x: { ...x, description: `${CALL} Pass 1.` } }),
      },
    },
  },
  "vscode/tool-count": {
    fail: { tools: tools(129) },
    pass: { tools: tools(128) },
    served: {
      more: Array.from({ length: 127 }, (_, index) => probe(`probe_tool_count_${index + 2}`)),
    },
  },
  "vscode/array-without-items": {
    fail: schema(object({ tags: { type: "array" } })),
    pass: schema(object({ tags: { type: "array", items: { type: "string" } } })),
    served: {
      probe: { inputSchema: input({ tags: { type: "array", description: "Leave out." } }) },
    },
  },
  "vscode/gpt-4-description-length": {
    fail: schema(object({ query: { type: "string", description: "d".repeat(1_025) } })),
    pass: schema(object({ query: { type: "string", description: "d".repeat(1_024) } })),
    served: {
      probe: {
        inputSchema: input({
          x: {
            ...x,
            description: filled("Pass 1. This description is 1,025 characters long.", 1_025),
          },
        }),
      },
    },
  },
  "vscode/gpt-4-dropped-constraints": {
    fail: schema(object({ query: { type: "string", maxLength: 200 } })),
    pass: schema(
      object({ query: { type: "string", maxLength: 200, description: "Up to 200 characters." } }),
    ),
    served: { probe: { inputSchema: input({ x: { ...x, maximum: 100 } }) } },
  },
  "vscode/name-characters": {
    fail: tool({ name: "search.docs" }),
    pass: tool({ name: "search-docs" }),
    served: { name: "probe.name_characters" },
  },
  // VS Code prefixes `mcp_loadsheet-fix_`, 18 characters, from the announced server name.
  "vscode/name-length": {
    fail: named(59),
    pass: named(58),
    served: { name: longName("probe_name_length_", 50) },
  },
  "vscode/structured-content-replaces-text": {
    fail: { content: [{ type: "text", text: "Found 2 pages." }], structuredContent: { count: 2 } },
    pass: { content: [{ type: "text", text: "Found 2 pages." }] },
    served: { result: hiddenText },
  },
  "gemini-cli/name-characters": {
    fail: tool({ name: "search/docs" }),
    pass: tool({ name: "search.docs:v1" }),
    served: { name: "probe/name_characters" },
  },
  "gemini-cli/name-length": {
    fail: named(58),
    pass: named(57),
    served: { name: longName("probe_name_length_", 58) },
  },
  "copilot-studio/numeric-exclusive-minimum": {
    fail: schema(object({ count: { type: "integer", exclusiveMinimum: 0 } })),
    pass: schema(object({ count: { type: "number", exclusiveMinimum: 0.5 } })),
    served: { probe: { inputSchema: input({ x: { ...x, exclusiveMinimum: 0 } }) } },
  },
  "copilot-studio/reference": {
    fail: schema(
      object({ filter: { $ref: "#/$defs/filter" } }, { $defs: { filter: { type: "string" } } }),
    ),
    pass: schema(object({ filter: { type: "string" } })),
    served: {
      probe: { inputSchema: input({ x: { $ref: "#/$defs/x" } }, { $defs: { x } }) },
    },
  },
  "copilot-studio/type-array": {
    fail: schema(object({ cursor: { type: ["string", "null"] } })),
    pass: schema(object({ cursor: { type: "string" } })),
    served: { probe: { inputSchema: input({ x: { ...x, type: ["integer", "null"] } }) } },
  },
  // An integer enum shows in the echo whether the client sent `1` or `"1"`.
  "copilot-studio/enum-as-string": {
    fail: schema(object({ sort: { type: "string", enum: ["asc", "desc"] } })),
    pass: schema(object({ sort: { type: "string" } })),
    served: { probe: { inputSchema: input({ x: { ...x, enum: [1, 2] } }) } },
  },
};

function serve(rule: string, client: string, served: Served): McpFixtureServer {
  const name = served.name ?? `probe_${rule.slice(client.length + 1).replaceAll("-", "_")}`;
  const tool = probe(name, served.probe);
  if (tool.description === undefined) delete tool.description;
  const given = served.instructions ?? instructions(rule);
  return {
    initialize: {
      serverInfo: { ...MCP_FIXTURE_SERVER_INFO },
      ...(given === false ? {} : { instructions: given }),
    },
    tools: [control, tool, ...(served.more ?? [])],
    probe: name,
    ...(served.result ? { result: served.result } : {}),
  };
}

/** One fixture per client rule, keyed by rule id, such as `vscode/tool-count`. */
export const mcpFixtures: Readonly<Record<string, McpRuleFixture>> = Object.fromEntries(
  Object.entries(definitions).map(([rule, { served, ...cases }]) => {
    const client = rule.slice(0, rule.indexOf("/")) as McpClient;
    return [rule, { rule, client, ...cases, server: serve(rule, client, served) }];
  }),
);
