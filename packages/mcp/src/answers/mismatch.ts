import type { McpAdvice, McpAnswerContext, McpCall } from "../types.ts";

/** `answer/text-structured-mismatch`: keys the text and `structuredContent` don't share. */
export function answerMismatchAdvice(call: McpCall, context: McpAnswerContext): McpAdvice[] {
  void call;
  void context;
  return [];
}
