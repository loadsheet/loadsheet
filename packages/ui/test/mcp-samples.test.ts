// @vitest-environment happy-dom
import { createApp, h, nextTick } from "vue";
import { describe, expect, it } from "vite-plus/test";
import McpBudget from "../src/components/McpBudget.vue";
import McpSamples from "../src/components/McpSamples.vue";
import type { McpCheckBudget } from "../src/lib/mcp";

function mount(component: unknown, props: Record<string, unknown>) {
  const root = document.createElement("div");
  document.body.append(root);
  createApp({ render: () => h(component as never, props) }).mount(root);
  return root;
}

describe("the MCP check's sample calls and budget in the browser", () => {
  it("asks the host to call the read-only tools", () => {
    const asked: number[] = [];
    const root = mount(McpSamples, { sampled: [], canSample: true, onSample: () => asked.push(1) });
    const button = root.querySelector<HTMLButtonElement>("button")!;
    expect(button.textContent!.trim()).toBe("Call read-only tools");
    button.click();
    expect(asked).toHaveLength(1);
  });

  it("opens the rest of the budget and keeps the button below it as Show less", async () => {
    const budget: McpCheckBudget = {
      ratio: 2.4,
      instructions: 40,
      tools: Array.from({ length: 7 }, (_, i) => ({
        tool: `tool_${i}`,
        description: 1,
        inputSchema: 1,
        outputSchema: 0,
        total: 10 + i,
      })),
      total: 91,
      outputSchemas: 0,
    };
    const root = mount(McpBudget, { budget });
    const names = () => [...root.querySelectorAll("td .mc-tn")].map((n) => n.textContent);
    expect(names()).toEqual(["tool_6", "tool_5", "tool_4", "tool_3", "tool_2"]);
    root.querySelector<HTMLButtonElement>(".more-b")!.click();
    await nextTick();
    expect(names()).toHaveLength(7);
    expect(root.querySelector(".more-b")!.textContent).toContain("Show less");
    // Sorting by Description flips nothing here but keeps every row open.
    root.querySelector<HTMLButtonElement>("th .sh")!.click();
    await nextTick();
    expect(names()).toHaveLength(7);
  });
});
