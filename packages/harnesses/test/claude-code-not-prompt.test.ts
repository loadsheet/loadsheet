import { describe, expect, it } from "vite-plus/test";
import { notPrompt } from "../src/claude-code-transcripts.ts";

const said = (content: unknown, rest: Record<string, unknown> = {}) => ({
  type: "user",
  message: { role: "user", content },
  ...rest,
});

describe("notPrompt", () => {
  it("passes prompt records without deciding who wrote them", () => {
    for (const record of [
      said("fix the build"),
      said("<div> does not centre in the sidebar"),
      said("Delegated task (from the parent thread): fix the build"),
      said([{ type: "text", text: "rename the helper" }]),
      said([{ type: "image", source: {} }]),
    ]) {
      expect(notPrompt(record)).toBeUndefined();
    }
  });

  it("says why a line is not one", () => {
    const cases = [
      [said("a summary of the work so far", { isCompactSummary: true }), "compaction"],
      [said("a skill's body", { isMeta: true }), "meta"],
      [said("the tests finished", { origin: { kind: "task-notification" } }), "origin"],
      [said("done", { toolUseResult: { stdout: "ok" } }), "tool-result"],
      [said([{ type: "tool_result", tool_use_id: "toolu_1", content: "ok" }]), "tool-result"],
      [said(""), "empty"],
      [said("  \n"), "empty"],
      [said([]), "empty"],
      [{ type: "user" }, "empty"],
      [said("<system-reminder>keep going</system-reminder>"), "wrapper"],
      [said("  <command-name>/compact</command-name>"), "wrapper"],
      [said("<task-notification>the tests finished</task-notification>"), "wrapper"],
      [said('<teammate-message teammate_id="lead">hello</teammate-message>'), "peer"],
      [said("[Request interrupted by user]"), "interrupt"],
      [said([{ type: "text", text: "[Request interrupted by user for tool use]" }]), "interrupt"],
    ] as const;
    for (const [record, reason] of cases) expect(notPrompt(record), reason).toBe(reason);
  });

  it("gives the first reason when a line has several", () => {
    expect(notPrompt(said("<system-reminder>x</system-reminder>", { isMeta: true }))).toBe("meta");
    expect(notPrompt(said("summary", { isMeta: true, isCompactSummary: true }))).toBe("compaction");
  });
});
