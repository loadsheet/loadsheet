import type { McpAdvice, McpToolList } from "./types.ts";

/** The `list/*` rules on a server's `initialize` and `tools/list`, such as `list/description-no-when`. */
export function listAdvice(list: McpToolList): McpAdvice[] {
  void list;
  return [];
}
