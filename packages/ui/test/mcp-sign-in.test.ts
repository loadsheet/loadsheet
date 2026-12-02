// @vitest-environment happy-dom
import { createApp, h, nextTick, reactive } from "vue";
import { RouterView, createMemoryHistory, createRouter } from "vue-router";
import { describe, expect, it, vi } from "vite-plus/test";
import { Landing, Mcp, type McpCheckError, type McpSignIn, createLoadsheet } from "../src/index";

const URL = "https://mcp.example.com/mcp";
const COMMAND = `npx loadsheet mcp ${URL}`;

async function mount(signIn?: McpSignIn) {
  const props = reactive({
    url: URL,
    error: { code: "auth-required", command: COMMAND, status: 401, oauth: true } as McpCheckError,
    signIn,
  });
  const clicks: number[] = [];
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "home", component: Landing },
      {
        path: "/mcp",
        name: "mcp",
        component: { render: () => h(Mcp, { ...props, onSignIn: () => clicks.push(1) }) },
      },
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
  const button = () =>
    [...root.querySelectorAll<HTMLButtonElement>(".mc-state button")].find((b) =>
      /Sign/.test(b.textContent!),
    );
  return { root, props, clicks, button };
}

describe("signing in to an MCP server from the page", () => {
  it("offers a sign-in to the host, emits signIn on click, and folds the command", async () => {
    const { root, clicks, button } = await mount("ready");
    expect(root.querySelector(".mc-state h2")!.textContent).toBe("This server needs a sign-in");
    expect(root.querySelector(".mc-state p")!.textContent).toContain(
      "the token stays in this tab, never reaching loadsheet.dev",
    );
    expect(button()!.textContent!.trim()).toBe("Sign in to mcp.example.com");
    expect(button()!.dataset.variant).toBe("solid");
    button()!.click();
    expect(clicks).toHaveLength(1);
    const fold = root.querySelector<HTMLDetailsElement>(".mc-state details")!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector("summary")!.textContent).toBe("Or run it on your machine");
    expect(fold.querySelector(".cmd code")!.textContent).toContain(COMMAND);
  });

  it("disables the button with a busy label while signing in", async () => {
    const { props, button } = await mount("ready");
    props.signIn = "signing-in";
    await nextTick();
    expect(button()!.disabled).toBe(true);
    expect(button()!.textContent!.trim()).toBe("Signing in…");
  });

  it("offers both CLI sign-in and a manual token when browser sign-in is blocked", async () => {
    const { root, props } = await mount("blocked");
    const tokenCommand = `${COMMAND} --header "Authorization: Bearer $TOKEN"`;
    props.error = { ...props.error, command: `${COMMAND} --login`, tokenCommand };
    await nextTick();
    const commands = [...root.querySelectorAll(".mc-state .cmd code")].map((code) =>
      code.textContent?.replace(/^\$/u, ""),
    );
    expect(commands).toEqual([`${COMMAND} --login`, tokenCommand]);
  });

  it("preserves the issuer refusal and copies a prompt for the manual token command", async () => {
    const { root, props } = await mount();
    const command = `${COMMAND} --header "Authorization: Bearer $TOKEN"`;
    const message = "The callback didn't identify the expected issuer.";
    props.error = { code: "auth-required", command, message };
    await nextTick();
    expect(root.querySelector(".mc-state")!.textContent).toContain(message);
    expect(root.querySelector(".mc-state .cmd code")!.textContent).toContain(command);
    const clipboard = vi.spyOn(navigator.clipboard, "write").mockResolvedValue(undefined);
    try {
      const copyPrompt = [...root.querySelectorAll<HTMLButtonElement>(".mc-state button")].find(
        (button) => button.textContent!.includes("Copy prompt for your agent"),
      );
      copyPrompt!.click();
      const [item] = clipboard.mock.calls[0]![0];
      const copied = await (await item!.getType("text/plain")).text();
      expect(copied).toContain(`Run \`${command}\` with my token`);
    } finally {
      clipboard.mockRestore();
    }
  });

  it("says why the last sign-in didn't finish, under the explanation", async () => {
    const { root, props } = await mount("ready");
    props.error = { ...props.error, message: "The sign-in was declined." };
    await nextTick();
    const lines = [...root.querySelectorAll(".mc-state p")].map((p) => p.textContent!.trim());
    expect(lines[0]).toContain("the token stays in this tab");
    expect(lines[1]).toBe("The sign-in was declined.");
  });
});
