import type { Finding } from "@loadsheet/schema";
import { shortenMemoryFix } from "../fixes.ts";
import { byEvidence, memoryFinding, memoryInstalls } from "./memory.ts";
import { defineRule } from "./rule.ts";

/**
 * A project's MEMORY.md index over maxLines lines or maxChars characters: every session in that
 * project loads it, so it should point to memories, not hold them. Size only, so it needs no signal.
 */
export const heavyMemory = defineRule({
  id: "heavy-memory",
  needs: [],
  run: (context) => {
    const { maxLines, maxChars } = context.options;
    const findings: Finding[] = [];
    for (const [item, all] of memoryInstalls(context)) {
      const over = all.filter(
        ({ item, memory }) => memory.lines > maxLines || item.chars.listed > maxChars,
      );
      if (!over.length) continue;
      const evidence = {
        lines: Math.max(...over.map(({ memory }) => memory.lines)),
        chars: Math.max(...over.map(({ item }) => item.chars.listed)),
        files: Math.max(...over.map(({ memory }) => memory.files)),
        maxLines,
        maxChars,
      };
      findings.push(
        memoryFinding("heavy-memory", "fix", item, over, evidence, ({ machine, item }) => [
          shortenMemoryFix(machine, item),
        ]),
      );
    }
    return findings.sort(byEvidence("chars"));
  },
});
