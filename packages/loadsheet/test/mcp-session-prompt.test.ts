import { readFileSync } from "node:fs";
import type {
  McpAnswer,
  McpAnswerCause,
  McpBudget,
  McpCall,
  McpReport,
  McpSession,
} from "@loadsheet/mcp";
import { describe, expect, it } from "vite-plus/test";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const doc = read("../../../docs/mcp-session-prompt.md");
const prompt = /```text\n([\s\S]*?)```/u.exec(doc)?.[1] ?? "";

// Typed, so a field renamed in the report or the session fails the typecheck until the prompt follows.
const SESSION: (keyof McpSession)[] = ["initialize", "tools", "calls"];
const CALL: (keyof McpCall)[] = ["name", "arguments", "result"];
const REPORT: (keyof McpReport)[] = ["budget", "diagnostics", "advice", "answers"];
const BUDGET: (keyof McpBudget)[] = ["total", "instructions", "tools"];
const ANSWER: (keyof McpAnswer)[] = ["tokens", "removable", "causes", "advice", "clientFindings"];
const CAUSE: (keyof McpAnswerCause)[] = ["cause", "tokens", "keys"];

describe("docs/mcp-session-prompt.md", () => {
  it("is linked from both READMEs", () => {
    expect(read("../../../README.md")).toContain("docs/mcp-session-prompt.md");
    expect(read("../README.md")).toContain("docs/mcp-session-prompt.md");
  });

  it("holds a prompt short enough to paste", () => {
    expect(prompt).toContain("npx loadsheet mcp mcp-session.json --json");
    expect(prompt.split("\n").length).toBeLessThanOrEqual(60);
  });

  it("records only read-only calls, and names --call for an HTTP server", () => {
    expect(prompt).toContain("`annotations.readOnlyHint` is `true`");
    expect(prompt).toContain("Never call any other tool");
    expect(prompt).toContain("--call samples.json");
  });

  it("names every field of the session and the report it reads", () => {
    for (const field of [...SESSION, ...REPORT, ...BUDGET, ...ANSWER, ...CAUSE])
      expect(prompt).toContain(`\`${field}\``);
    expect(prompt).toContain(`{ ${CALL.map((field) => `"${field}"`).join(", ")} }`);
  });
});
