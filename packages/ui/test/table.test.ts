import { nextTick, reactive, ref } from "vue";
import { describe, expect, it } from "vite-plus/test";
import { dropGoneFilter } from "../src/lib/table";

describe("a chip filter", () => {
  it("turns off when its chip leaves, so the rows come back", async () => {
    // Never used is on in Claude Code; Codex reads no calls of yours, so it has no never-used chip.
    const counts = reactive({ used: 7, never: 7 });
    const use = ref<"all" | "used" | "never">("never");
    dropGoneFilter(use, () => ({ ...counts }));
    Object.assign(counts, { used: 8, never: 0 });
    await nextTick();
    expect(use.value).toBe("all");
  });

  it("stays on while its chip is still there", async () => {
    const counts = reactive({ used: 7, never: 7 });
    const use = ref<"all" | "used" | "never">("used");
    dropGoneFilter(use, () => ({ ...counts }));
    Object.assign(counts, { used: 8, never: 0 });
    await nextTick();
    expect(use.value).toBe("used");
  });
});
