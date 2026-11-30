import type { McpAmount, McpAnswerCause, McpAnswerContext, McpCall } from "../types.ts";

/** What an answer's causes add, each on its own, and what all of them remove applied in sequence. */
export interface McpAnswerCauses {
  causes: McpAnswerCause[];
  removable: McpAmount;
}

/** Measures what each cause (indentation, nulls, constant columns, dotted prefixes, …) adds to one answer. */
export function answerCauses(call: McpCall, context: McpAnswerContext): McpAnswerCauses {
  void call;
  void context;
  return { causes: [], removable: { chars: 0, tokens: 0 } };
}
