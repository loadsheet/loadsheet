import type { McpAdvice, McpAnswerContext, McpCall } from "../types.ts";

/** `answer/raw-http-error` and `answer/error-no-next-step` on an `isError` answer. */
export function answerErrorAdvice(call: McpCall, context: McpAnswerContext): McpAdvice[] {
  void call;
  void context;
  return [];
}
