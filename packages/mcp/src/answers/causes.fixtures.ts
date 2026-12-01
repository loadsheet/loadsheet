import type { McpCall, McpSession, McpTool } from "../types.ts";
import type { McpAnswerCauseId } from "./causes.ts";

/** A call whose answer has the cause (`fail`) and a near miss that doesn't (`pass`). */
export interface AnswerCauseFixture {
  pass: McpCall;
  fail: McpCall;
}

const UUIDS = [
  "3f2b9c1e-7a4d-4e8b-9c0f-1a2b3c4d5e6f",
  "8d7c6b5a-4e3f-4a1b-8c9d-0e1f2a3b4c5d",
] as const;

/** Tools whose inputs take no id, so a UUID in an answer can't be sent back. */
export const answerCauseTools: McpTool[] = [
  {
    name: "lookup",
    description: "Use this to look up demo records by name.",
    inputSchema: { type: "object", properties: { query: { type: "string" } }, required: ["query"] },
  },
];

const text = (value: unknown, indent?: number): McpCall["result"] => ({
  content: [{ type: "text", text: JSON.stringify(value, null, indent) }],
});

/**
 * One pass and one fail call per cause. Each fail answer has only its own cause; each pass answer
 * comes close to it without having it. `sentinel` sits in every value that could be private.
 */
export function answerCauseFixtures(
  sentinel: string,
): Record<McpAnswerCauseId, AnswerCauseFixture> {
  const S = sentinel;
  const call = (name: string, result: McpCall["result"]): McpCall => ({
    name,
    arguments: { query: S },
    result,
  });
  return {
    "dotted-prefix": {
      // One dotted key, used once, is not a repeated prefix.
      pass: call("dotted_prefix_pass", text({ "customer.name": S, note: `${S} note` })),
      fail: call(
        "dotted_prefix_fail",
        text({ "customer.name": S, "customer.city": `${S} city`, "customer.code": `${S} code` }),
      ),
    },
    uuid: {
      // Ids that aren't UUIDs.
      pass: call("uuid_pass", text({ name: S, ref: `${S}-ord-1` })),
      fail: call("uuid_fail", text({ name: S, ref: UUIDS[0], related: [...UUIDS] })),
    },
    "constant-column": {
      // Every column varies across three rows; two rows sharing a value is too few.
      pass: call(
        "constant_column_pass",
        text({
          rows: [1, 2, 3].map((n) => ({
            name: `${S}-${n}`,
            status: ["open", "held", "done"][n - 1],
          })),
          pair: [1, 2].map((n) => ({ name: `${S}-${n}`, status: "open" })),
        }),
      ),
      fail: call(
        "constant_column_fail",
        text({ rows: [1, 2, 3].map((n) => ({ name: `${S}-${n}`, status: "open" })) }),
      ),
    },
    null: {
      // A null inside an array is an item, not a field.
      pass: call("null_pass", text({ name: S, scores: [1, null, 2] })),
      fail: call("null_fail", text({ name: S, note: null, alias: "", tags: [], extra: {} })),
    },
    decimals: {
      // Four decimals are kept.
      pass: call("decimals_pass", text({ name: S, score: 0.1234, total: 1250.5 })),
      fail: call("decimals_fail", text({ name: S, score: 0.123456789, total: 1250.123456 })),
    },
    midnight: {
      // A key with one timestamp past midnight holds times, not dates.
      pass: call(
        "midnight_pass",
        text({ name: S, due: ["2026-10-01T00:00:00Z", "2026-10-02T13:30:00Z"] }),
      ),
      fail: call(
        "midnight_fail",
        text({ name: S, due: ["2026-10-01T00:00:00Z", "2026-10-08T00:00:00.000Z"] }),
      ),
    },
    color: {
      // A hash that isn't hex, and a color named in prose.
      pass: call("color_pass", text({ name: S, tag: "#bug", label: `${S} in red` })),
      fail: call("color_fail", text({ name: S, color: "#ff8800", fill: "rgba(0, 0, 0, 0.4)" })),
    },
    indent: {
      pass: {
        name: "indent_pass",
        arguments: { query: S },
        result: {
          content: [{ type: "text", text: JSON.stringify({ name: S, city: `${S} city` }) }],
          structuredContent: { name: S, city: `${S} city` },
        },
      },
      fail: call("indent_fail", text({ name: S, city: `${S} city` }, 2)),
    },
  };
}

/** Every cause fixture in one recorded session, with an error answer, as the privacy test wants. */
export function answerCauseSession(sentinel: string): McpSession {
  const fixtures = answerCauseFixtures(sentinel);
  return {
    initialize: {
      protocolVersion: "2025-06-18",
      serverInfo: { name: "answer-causes-fixture", version: "1" },
      instructions: "Look up demo records with lookup.",
    },
    tools: answerCauseTools,
    calls: [
      ...Object.values(fixtures).flatMap(({ pass, fail }) => [pass, fail]),
      {
        name: "lookup",
        arguments: { query: sentinel },
        result: {
          isError: true,
          content: [
            { type: "text", text: `No demo record named ${sentinel}. Try a shorter name.` },
          ],
        },
      },
    ],
  };
}
