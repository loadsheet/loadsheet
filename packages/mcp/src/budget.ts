import { claudeTokens, MCP_CHARS_PER_TOKEN } from "./tokens.ts";
import type { McpBudget, McpToolList } from "./types.ts";

const size = (value: unknown) => (value === undefined ? 0 : (JSON.stringify(value)?.length ?? 0));

/** What a server's instructions and each tool cost in Claude tokens before any call. */
export function mcpBudget(list: McpToolList, ratio: number = MCP_CHARS_PER_TOKEN.list): McpBudget {
  let chars = 0;
  let outputChars = 0;
  const tools = list.tools.map((tool) => {
    const { outputSchema, ...entry } = tool;
    const entryChars = size(entry);
    const outputSchemaChars = size(outputSchema);
    chars += entryChars;
    outputChars += outputSchemaChars;
    return {
      tool: tool.name,
      description: claudeTokens(
        typeof tool.description === "string" ? tool.description.length : 0,
        ratio,
      ),
      inputSchema: claudeTokens(size(tool.inputSchema), ratio),
      outputSchema: claudeTokens(outputSchemaChars, ratio),
      total: claudeTokens(entryChars, ratio),
    };
  });
  const instructions = list.initialize?.instructions;
  return {
    ratio,
    instructions: claudeTokens(typeof instructions === "string" ? instructions.length : 0, ratio),
    tools,
    total: claudeTokens(chars, ratio),
    outputSchemas: claudeTokens(outputChars, ratio),
  };
}
