// @vitest-environment happy-dom
import { createApp, h, nextTick } from "vue";
import { RouterView, createMemoryHistory, createRouter } from "vue-router";
import { describe, expect, it, vi } from "vite-plus/test";
import McpBudget from "../src/components/McpBudget.vue";
import McpSamples from "../src/components/McpSamples.vue";
import { Landing, Mcp, createLoadsheet } from "../src/index";
import type { McpCheckBudget } from "../src/lib/mcp";

function mount(component: unknown, props: Record<string, unknown>) {
  const root = document.createElement("div");
  document.body.append(root);
  createApp({ render: () => h(component as never, props) }).mount(root);
  return root;
}

/** The whole MCP view, under the router and state it needs. */
async function mountView(props: Record<string, unknown>) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "home", component: Landing },
      { path: "/mcp", name: "mcp", component: { render: () => h(Mcp, props) } },
    ],
  });
  const root = document.createElement("div");
  document.body.append(root);
  createApp({ render: () => h(RouterView) })
    .use(createLoadsheet({ shareBase: () => "https://loadsheet.dev/" }))
    .use(router)
    .mount(root);
  await router.push("/mcp");
  await router.isReady();
  await nextTick();
  return root;
}

describe("the MCP check's sample calls and budget in the browser", () => {
  it("asks the host to preview without selecting tools", () => {
    const asked: (string[] | undefined)[] = [];
    const root = mount(McpSamples, {
      sampled: [],
      canSample: true,
      onSample: (selected?: string[]) => asked.push(selected),
    });
    const button = root.querySelector<HTMLButtonElement>("button")!;
    expect(button.textContent!.trim()).toBe("Preview sample calls");
    button.click();
    expect(asked).toEqual([undefined]);
  });

  it("shows arguments and sends only selected tools after confirmation", async () => {
    const asked = vi.fn();
    const root = mount(McpSamples, {
      sampled: [],
      canSample: true,
      signedIn: true,
      onSample: asked,
      preview: [
        { name: "search", arguments: { query: "a" } },
        { name: "list", arguments: {} },
      ],
    });
    expect(root.textContent).toContain('"query":"a"');
    expect(root.textContent).toContain("could change your data");
    const submit = root.querySelector<HTMLButtonElement>("form button")!;
    expect(submit.disabled).toBe(true);
    root.querySelectorAll<HTMLInputElement>("input")[1]!.click();
    await nextTick();
    expect(submit.disabled).toBe(false);
    expect(asked).not.toHaveBeenCalled();
    root.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(asked).toHaveBeenCalledExactlyOnceWith(["list"]);
  });

  it("says why when the host couldn't call at all", () => {
    const root = mount(McpSamples, {
      sampled: [],
      canSample: true,
      failed: { reason: "network" },
    });
    expect(root.textContent).toContain("This tab couldn't reach the server");
    expect(root.textContent).not.toContain("with your sign-in");
  });

  it("distinguishes preview skips from the completed sample batch", () => {
    const cancel = vi.fn();
    const root = mount(McpSamples, {
      sampled: ["search"],
      refused: [{ name: "write", reason: "not-read-only" }],
      canSample: true,
      preview: [],
      previewRefused: [{ name: "search", reason: "arguments-too-large" }],
      onCancel: cancel,
    });
    expect(root.querySelector("form")?.textContent).toContain("Skipped in this preview");
    expect(root.querySelector("form")?.textContent).toContain(
      "Sample arguments exceed the size budget",
    );
    expect(root.querySelector("form")?.textContent).not.toContain("write");
    expect(root.textContent).toContain("Called in the last run");
    expect(root.textContent).toContain("Not called in the last run");
    root.querySelector<HTMLButtonElement>("form button")!.click();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("hands a pasted or dropped session to the host", async () => {
    const pasted: string[] = [];
    const root = await mountView({ onPaste: (text: string) => pasted.push(text) });
    const box = root.querySelector<HTMLTextAreaElement>(".mc-paste textarea")!;
    const check = root.querySelector<HTMLButtonElement>(".mc-paste button")!;
    expect(check.disabled).toBe(true);
    box.value = '{"tools":[]}';
    box.dispatchEvent(new Event("input"));
    await nextTick();
    check.click();
    expect(pasted).toEqual(['{"tools":[]}']);

    const file = new File(['{"tools":[],"calls":[]}'], "session.json");
    const drop = new Event("drop", { cancelable: true }) as DragEvent;
    Object.defineProperty(drop, "dataTransfer", { value: { files: [file] } });
    box.dispatchEvent(drop);
    await vi.waitFor(() => expect(pasted).toHaveLength(2));
    expect(pasted[1]).toBe('{"tools":[],"calls":[]}');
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
