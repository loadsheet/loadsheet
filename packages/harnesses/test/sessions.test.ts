import { describe, expect, it } from "vite-plus/test";
import { sumUsage, type SessionModelUsage } from "../src/sessions.ts";
import { addUsage, jsonLines } from "../src/sessions/session.ts";

const tokens = (input: number, output: number) => ({
  input,
  cacheRead: 10,
  cacheWrite: 1,
  output,
  reasoning: 2,
});

describe("addUsage", () => {
  it("keeps one entry per model, thread and agent", () => {
    const usage: SessionModelUsage[] = [];
    addUsage(usage, { model: "a", thread: "main" }, tokens(5, 7));
    addUsage(usage, { model: "a", thread: "main" }, tokens(1, 1));
    addUsage(usage, { model: "b", thread: "main" }, tokens(3, 3));
    addUsage(usage, { model: "a", thread: "subagent", agent: "x" }, tokens(4, 4));
    expect(usage).toEqual([
      {
        model: "a",
        thread: "main",
        input: 6,
        cacheRead: 20,
        cacheWrite: 2,
        output: 8,
        reasoning: 4,
      },
      { model: "b", thread: "main", ...tokens(3, 3) },
      { model: "a", thread: "subagent", agent: "x", ...tokens(4, 4) },
    ]);
    expect(sumUsage(usage)).toEqual({
      input: 13,
      cacheRead: 40,
      cacheWrite: 4,
      output: 15,
      reasoning: 8,
    });
  });
});

describe("jsonLines", () => {
  it("counts the lines that hold no object and passes over blank ones", () => {
    const text = '{"type":"a"}\n\n[1]\n{"type":"b"}\n{"type":"assistant","partial';
    expect(jsonLines(text)).toEqual({ records: [{ type: "a" }, { type: "b" }], unread: 2 });
  });
});
