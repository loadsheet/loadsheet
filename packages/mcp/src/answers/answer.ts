import type { McpToolResult } from "../types.ts";

/** The answer's text items joined by line breaks, as a client puts them in the model's context. */
export function answerText(result: McpToolResult): string {
  return (result.content ?? [])
    .filter((item) => item?.type === "text" && typeof item.text === "string")
    .map((item) => item.text)
    .join("\n");
}

/** The answer's text length, or its structured content's when it has no text. */
export function answerChars(result: McpToolResult): number {
  const text = answerText(result);
  if (text) return text.length;
  if (result.structuredContent === undefined || result.structuredContent === null) return 0;
  return JSON.stringify(result.structuredContent).length;
}
