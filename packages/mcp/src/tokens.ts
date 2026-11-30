/**
 * Characters per Claude token, measured with Claude 5.5's token counter on recorded servers and
 * synthetic answers (Opus, Sonnet and Haiku count the same). ÷ 4 fits OpenAI's o200k, not Claude.
 * `claude-code/result-token-warning` keeps ÷ 4 because it copies Claude Code's own estimate.
 */
export const MCP_CHARS_PER_TOKEN = {
  /** `tools/list` entries, schemas and instructions: 2.42 to 2.91 on four servers. */
  list: 2.4,
  /** A `tools/call` answer's text: the median of the recorded answers. */
  answer: 2.2,
  /** Repeated dotted key prefixes, such as `order.customer.`: 1.97 on the synthetic orders. */
  dottedPrefix: 2.0,
  /** UUIDs. */
  uuid: 1.5,
  /** Indentation and line breaks in pretty-printed JSON. */
  indent: 3.4,
} as const;

/** Claude tokens for a count of characters at a chars-per-token ratio, rounded. */
export function claudeTokens(chars: number, ratio: number = MCP_CHARS_PER_TOKEN.list): number {
  return Math.round(chars / ratio);
}
