import { createSSRApp, h } from "vue";
import { RouterView, createMemoryHistory, createRouter } from "vue-router";
import { renderToString } from "vue/server-renderer";
import { describe, expect, it } from "vite-plus/test";
import { Landing, Mcp, Overlays, createLoadsheet } from "../src/index";
import {
  type McpCheck,
  mcpAuthPrompt,
  mcpFailure,
  mcpFixPrompt,
  anchorOf,
  mcpAnchor,
  mcpHash,
  mcpProblems,
  mcpTarget,
  mcpUrl,
  mcpVerdict,
  sharedFix,
  sharedHead,
} from "../src/lib/mcp";

const URL = "https://mcp.example.com/mcp";
const ok = { status: "ok" as const };

// Two clients: Cursor drops a tool (error), the Directory wants titles (warn), Codex rewrites a name (info).
const check: McpCheck = {
  server: { name: "Example", version: "1.2.0" },
  toolCount: 2,
  clients: [
    { id: "cursor", label: "Cursor" },
    { id: "claude-directory", label: "Anthropic's Connectors Directory" },
    { id: "codex", label: "Codex" },
  ],
  diagnostics: [
    {
      code: "MCP0001",
      severity: "warn",
      tool: "search",
      clients: ["claude-directory"],
      fix: "Add `title` to the tool's annotations.",
      findings: [
        {
          client: "claude-directory",
          severity: "warn",
          message: "Directory review requires a title.",
          source: { url: "https://claude.com/docs/connectors" },
        },
      ],
    },
    {
      code: "MCP0005",
      severity: "error",
      tool: "fetch_everything",
      clients: ["cursor"],
      fix: "Split the tool.",
      findings: [{ client: "cursor", severity: "error", message: "Cursor leaves it out." }],
    },
    {
      code: "MCP0007",
      severity: "info",
      tool: "search",
      clients: ["codex"],
      fix: "Nothing to change.",
      findings: [{ client: "codex", severity: "info", message: "Codex prefixes the name." }],
    },
  ],
  matrix: {
    server: { cursor: ok, "claude-directory": ok, codex: ok },
    tools: [
      {
        tool: "search",
        clients: { cursor: ok, "claude-directory": { status: "warn" }, codex: { status: "info" } },
      },
      {
        tool: "fetch_everything",
        clients: { cursor: { status: "error" }, "claude-directory": ok, codex: ok },
      },
    ],
  },
  ci: `npx loadsheet mcp ${URL}`,
};

describe("the MCP check's reading of an answer", () => {
  it("sorts problems worst first and keeps notes apart", () => {
    expect(mcpProblems(check).map((p) => `${p.code} ${p.severity}`)).toEqual([
      "MCP0005 error",
      "MCP0001 warn",
      "MCP0007 info",
    ]);
  });

  it("says which clients break", () => {
    expect(mcpVerdict(check)).toEqual({ breaks: true, title: "Breaks in 1 of 3 clients" });
    const clean = { ...check, diagnostics: [], matrix: { server: {}, tools: [] } };
    expect(mcpVerdict(clean)).toMatchObject({ breaks: false, title: "Works in all 3 clients" });
  });

  it("names a standard-harness break without counting it against all of Copilot Studio", () => {
    const scoped = { ...check, copilotStudioStandardBreaks: true as const };
    expect(mcpVerdict(scoped).title).toBe(
      "Breaks in 1 of 3 clients; Copilot Studio's standard harness can break",
    );
    expect(mcpVerdict({ ...scoped, matrix: { server: {}, tools: [] } })).toEqual({
      breaks: true,
      title: "Copilot Studio's standard harness can break",
    });
  });

  it("hands every problem but the notes to the agent, with the command that confirms the fix", () => {
    const prompt = mcpFixPrompt(check, URL);
    expect(prompt).toContain(`checked it at ${URL} against 3 MCP clients`);
    expect(prompt).toContain(
      "1. MCP0005 (error) tool `fetch_everything` in Cursor: Split the tool. Docs: https://loadsheet.dev/docs/reference/mcp#mcp0005",
    );
    expect(prompt).toContain("2. MCP0001 (warn) tool `search` in Anthropic's Connectors Directory");
    expect(prompt).not.toContain("MCP0007");
    expect(prompt).toContain(`Then run \`npx loadsheet mcp ${URL}\``);
  });

  it("asks for the file command when a pasted session named no URL", () => {
    const prompt = mcpFixPrompt(check);
    expect(prompt).toContain("loadsheet.dev checked it against 3 MCP clients");
    expect(prompt).toContain("run `npx loadsheet mcp <file>` on it");
  });

  it("includes sign-in in the verification command for a signed-in report", () => {
    expect(mcpFixPrompt({ ...check, signedIn: true }, URL)).toContain(
      `npx loadsheet mcp ${URL} --login`,
    );
  });

  it("shows the parser's own words for a paste that isn't a session", () => {
    expect(mcpFailure({ code: "invalid-session", message: "That isn't JSON." })).toEqual({
      title: "That isn't a tools/list or a session",
      text: "That isn't JSON.",
    });
  });

  it("names each diagnostic by code and tool in the URL fragment", () => {
    const problems = mcpProblems(check);
    expect(mcpAnchor({ code: "MCP0001", tool: "get-blog-post" })).toBe("MCP0001-get-blog-post");
    expect(mcpAnchor({ code: "MCP0009" })).toBe("MCP0009");
    expect(mcpHash("MCP0001-my tool")).toBe("#MCP0001-my%20tool");
    expect(anchorOf("#MCP0001-my%20tool")).toBe("MCP0001-my tool");
    expect(anchorOf("#%E0%A4%A")).toBe("");

    expect(mcpTarget(problems, "MCP0001-search")).toMatchObject({
      problem: { code: "MCP0001", severity: "warn" },
      item: { tool: "search" },
      anchor: "MCP0001-search",
    });
    // The code part in any case, as the docs' anchors are lower case; a bare code is its first problem.
    expect(mcpTarget(problems, "mcp0007-search")).toMatchObject({
      problem: { code: "MCP0007", severity: "info" },
      anchor: "MCP0007-search",
    });
    expect(mcpTarget(problems, "mcp0005")).toMatchObject({ anchor: "MCP0005" });
    expect(mcpTarget(problems, "MCP0005")?.item).toBeUndefined();
    expect(mcpTarget(problems, "MCP0001-nope")).toBeUndefined();
    expect(mcpTarget(problems, "")).toBeUndefined();
  });

  it("shows a fix once when tools differ only in a quoted value", () => {
    const title = (t: string) => `Add \`title: "${t}"\` to the tool's annotations.`;
    expect(sharedFix([title("Get Blog Post"), title("Get Changelog")])).toEqual({
      fix: 'Add `title: "…"` to the tool\'s annotations.',
      values: ["Get Blog Post", "Get Changelog"],
    });
    // Different sentences, or the same one twice, have no shared fix.
    expect(sharedFix(["Split the tool.", "Rename the tool."])).toBeUndefined();
    expect(sharedFix([title("A"), title("A")])).toBeUndefined();
    // A quote escaped inside the value doesn't end it.
    expect(sharedFix([title('Say \\"Hi\\"'), title('Say \\"Bye\\"')])).toBeUndefined();
  });

  it("shows the sentences every fix starts with once, and what some add", () => {
    expect(sharedHead(["Rename it.", "Rename it. Then list the values."])).toEqual({
      head: "Rename it.",
      rest: ["", "Then list the values."],
    });
    expect(sharedHead(["Split it.", "Rename it."])).toBeUndefined();
    expect(sharedHead(["Rename it.", "Rename it."])).toBeUndefined();
  });

  it("adds https to a bare host", () => {
    expect(mcpUrl(" mcp.deepwiki.com/mcp ")).toBe("https://mcp.deepwiki.com/mcp");
    expect(mcpUrl("http://example.com")).toBe("http://example.com");
  });

  it("hands the agent a prompt that fits the command: a token in TOKEN, or a sign-in with --login", () => {
    const header = `npx loadsheet mcp ${URL} --header "Authorization: Bearer $TOKEN"`;
    expect(mcpAuthPrompt(header, "mcp.example.com")).toContain(
      "with my token for mcp.example.com in TOKEN",
    );
    const login = mcpAuthPrompt(`npx loadsheet mcp ${URL} --login`, "mcp.example.com", true);
    expect(login).toBe(
      `Run \`npx loadsheet mcp ${URL} --login\`. If it shows a link to sign in to mcp.example.com, give it to me and wait while I sign in. Then fix what it reports in my MCP server's tools/list.`,
    );
    expect(login).not.toContain("TOKEN");
  });

  it("words failures plainly, with what the server said when it adds something", () => {
    expect(mcpFailure({ code: "not-mcp", message: "initialize answered HTTP 405." })).toEqual({
      title: "That URL isn't an MCP server",
      text: "It didn't answer like one. The endpoint often ends in /mcp.",
      said: "initialize answered HTTP 405.",
    });
    expect(mcpFailure({ code: "private-host", message: "anything" })).toMatchObject({
      local: true,
    });
    expect(mcpFailure({ code: "private-host", message: "anything" }).said).toBeUndefined();
    expect(mcpFailure({ code: "boom" }).title).toBe("Something went wrong");
  });
});

async function render(url: string, props: Record<string, unknown> = {}, withMcp = true) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", name: "home", component: Landing },
      // The landing page links to these.
      { path: "/report", name: "report", component: Landing },
      { path: "/pack/:slug+", name: "pack", component: Landing },
      ...(withMcp ? [{ path: "/mcp", name: "mcp", component: Mcp, props: () => props }] : []),
    ],
  });
  const app = createSSRApp({ render: () => [h(RouterView), h(Overlays)] })
    .use(createLoadsheet({ shareBase: () => "https://loadsheet.dev/" }))
    .use(router);
  await router.push(url);
  await router.isReady();
  return renderToString(app);
}

describe("the MCP check page on a server", () => {
  it("renders the form and three servers to try", async () => {
    const html = await render("/mcp");
    expect(html).toContain("Does your MCP server work in every client?");
    for (const s of ["mcp.deepwiki.com/mcp", "nuxt.com/mcp", "mcp.linear.app/mcp"])
      expect(html).toContain(s);
  });

  it("renders a result: verdict and broken clients aside, problems with doc links, notes open, CI folded", async () => {
    const html = await render("/mcp", { url: URL, result: check });
    expect(html).toContain("Breaks in 1 of 3 clients");
    expect(html).toContain("Example 1.2.0 · 2 tools · mcp.example.com/mcp");
    expect(html).toContain("Copy fix prompt");
    expect(html).toContain("<span>breaks</span>");
    expect(html.indexOf("Clients leave tools out")).toBeLessThan(
      html.indexOf("Tools have no display title"),
    );
    expect(html).toContain('href="https://loadsheet.dev/docs/reference/mcp#mcp0005"');
    expect(html).toContain("Notes on client behavior");
    // Clients with a problem get a row; the rest are marks with the count beside them.
    expect(html).toContain('aria-label="Clients with problems"');
    expect(html).toContain('data-slot="avatar" tabindex="0" aria-label="Codex"');
    expect(html).toContain("1 fine");
    expect(html).toContain("Run in CI");
    expect(html).toContain(`title="${check.ci}"`);
    expect(html).not.toContain("--copilot-studio-standard");
    // Each card carries its code as an id, and the shared-link button.
    expect(html).toContain('id="MCP0005"');
    expect(html).toContain('id="MCP0001"');
    expect(html).toContain('aria-label="Copy a link to MCP0005"');
  });

  it("explains the standard-harness flag without adding it to the copied CI command", async () => {
    const result: McpCheck = { ...check, copilotStudioStandardBreaks: true };
    const html = await render("/mcp", { url: URL, result });
    expect(html).toContain("Default check");
    expect(html).toContain(`title="${check.ci}"`);
    expect(html).toContain("Copilot Studio’s standard harness");
    expect(html).toContain("<code>--copilot-studio-standard</code>");
    expect(html).toContain("a loadsheet version that supports it");
    expect(html).not.toContain(`title="${check.ci} --copilot-studio-standard"`);
    expect(html.match(/aria-label="Copy command"/g)).toHaveLength(1);
  });

  it("does not offer a live CI command for a pasted report", async () => {
    const result: McpCheck = {
      toolCount: 0,
      clients: [],
      diagnostics: [],
      matrix: { server: {}, tools: [] },
      copilotStudioStandardBreaks: true,
    };
    const html = await render("/mcp", { result });
    expect(html).not.toContain("Run in CI");
  });

  it("links each tool row to its diagnostic", async () => {
    const tools = ["a", "b", "c", "d", "get-blog-post"];
    const many: McpCheck = {
      ...check,
      diagnostics: tools.map((tool) => ({
        code: "MCP0001",
        severity: "warn" as const,
        tool,
        clients: ["claude-directory"],
        fix: `Add a title to \`${tool}\`.`,
        findings: [
          { client: "claude-directory", severity: "warn" as const, message: "Needs one." },
        ],
      })),
    };
    const html = await render("/mcp", { url: URL, result: many });
    expect(html).toContain('<li id="MCP0001-get-blog-post">');
    expect(html).toContain('href="#MCP0001-get-blog-post"');
    // The common instruction is visible once; exact fixes are available in the collapsed disclosures.
    expect(html.match(/<p class="mc-fix">Add a title to <code>…<\/code>\.<\/p>/g)).toHaveLength(1);
    expect(html).toContain(
      'class="mc-exact" style="display:none;">Add a title to <code>get-blog-post</code>.',
    );
  });

  it("shows each fix once above the tools that take it", async () => {
    const result = (fixes: string[]): McpCheck => ({
      ...check,
      toolCount: fixes.length,
      diagnostics: fixes.map((fix, i) => ({
        code: "MCP0007",
        severity: "warn" as const,
        tool: `t${i}`,
        clients: ["codex"],
        fix,
        findings: [{ client: "codex", severity: "warn" as const, message: "Renames it." }],
      })),
    });
    // The sentence every fix starts with covers every tool; the one that adds a sentence names its tool under it.
    const head = await render("/mcp", {
      url: URL,
      result: result([
        "Rename it.",
        "Rename it.",
        "Rename it. Then list the values.",
        "Rename it.",
      ]),
    });
    expect(head.match(/Rename it\./g)).toHaveLength(1);
    expect(head).toContain("All 4 tools");
    expect(head).toContain('<p class="mc-fix">Then list the values.</p>');
    expect(head).toContain('id="MCP0007-t2"');
    expect(head).not.toContain('id="MCP0007-t0"');
    // Fixes with nothing in common show once each, above their own tools.
    const apart = await render("/mcp", {
      url: URL,
      result: result(["Split it.", "Split it.", "Rename it."]),
    });
    expect(apart.match(/<p class="mc-fix"/g)).toHaveLength(2);
    expect(apart).toContain('id="MCP0007-t0"');
  });

  it("gives a server that wants a token the command to run locally", async () => {
    const command = `npx loadsheet mcp ${URL} --header "Authorization: Bearer $TOKEN"`;
    const error = { code: "auth-required", command, status: 403 };
    const html = await render("/mcp", { url: URL, error });
    expect(html).toContain("This server needs a token");
    expect(html).toContain("mcp.example.com answered HTTP 403");
    expect(html).toContain("--header &quot;Authorization: Bearer $TOKEN&quot;");
    expect(html).toContain("Copy prompt for your agent");
    expect(html).not.toContain("Sign in to");
    // Without the status the line stays generic; without OAuth the sign-in prop changes nothing.
    const plain = await render("/mcp", {
      url: URL,
      error: { code: "auth-required", command },
      signIn: "ready",
    });
    expect(plain).toContain("mcp.example.com won&#39;t answer without a token.");
    expect(plain).not.toContain("HTTP");
    expect(plain).not.toContain("Sign in to");
  });

  it("says it is checking whether this browser can sign in, with no button yet", async () => {
    const error = { code: "auth-required", command: `npx loadsheet mcp ${URL}`, oauth: true };
    const html = await render("/mcp", { url: URL, error, signIn: "checking" });
    expect(html).toContain("This server needs a sign-in");
    expect(html).toContain("Checking whether this browser can sign in…");
    // The header's theme toggle is a button too, so look only at the sign-in state.
    const state = html.slice(html.indexOf('class="mc-state"'));
    expect(state).not.toContain("<button");
    expect(html).not.toContain("Copy prompt for your agent");
  });

  it("offers a sign-in to the host, with the command folded under it", async () => {
    const command = `npx loadsheet mcp ${URL} --login`;
    const error = { code: "auth-required", command, status: 401, oauth: true };
    const html = await render("/mcp", { url: URL, error, signIn: "ready" });
    expect(html).toContain("This server needs a sign-in");
    expect(html).toContain(
      "You sign in between this tab and mcp.example.com, and the token stays in this tab, never reaching loadsheet.dev.",
    );
    expect(html).toMatch(/data-variant="solid">\s*Sign in to mcp\.example\.com\s*<\/button>/);
    expect(html).toMatch(
      /<details class="mc-fold"><summary>Or run it on your machine<\/summary>.*npx loadsheet mcp https:\/\/mcp\.example\.com\/mcp --login.*<\/details>/s,
    );
    // While the sign-in runs, the button is disabled and says so.
    const busy = await render("/mcp", { url: URL, error, signIn: "signing-in" });
    expect(busy).toMatch(/data-variant="solid" disabled>\s*Signing in…\s*<\/button>/);
  });

  it("tells a visitor whose browser can't sign in to run the check with --login", async () => {
    const command = `npx loadsheet mcp ${URL} --login`;
    const error = { code: "auth-required", command, status: 401, oauth: true };
    const html = await render("/mcp", { url: URL, error, signIn: "blocked" });
    expect(html).toContain("This server needs a sign-in");
    expect(html).toContain("mcp.example.com doesn&#39;t let a web page sign in");
    expect(html).toContain(`<span class="pr" aria-hidden="true">$</span>${command}`);
    expect(html).toContain("Copy prompt for your agent");
    expect(html).not.toContain("TOKEN");
    expect(html).not.toContain("Sign in to");
  });

  it("renders a report read with the visitor's own sign-in", async () => {
    const html = await render("/mcp", { url: URL, result: { ...check, signedIn: true } });
    expect(html).toContain(
      "Read in this tab with your sign-in. Nothing was sent to loadsheet.dev.",
    );
    expect(await render("/mcp", { url: URL, result: check })).not.toContain("your sign-in");
  });

  it("renders a failure as a plain line", async () => {
    const html = await render("/mcp", {
      url: "https://example.com",
      error: { code: "not-mcp", message: "initialize answered HTTP 405." },
    });
    expect(html).toContain("That URL isn&#39;t an MCP server");
    expect(html).toContain("The server said: initialize answered HTTP 405.");
  });

  it("links the header to the check only where a host registers it", async () => {
    expect(await render("/")).toContain('href="/mcp"');
    expect(await render("/", {}, false)).not.toContain('href="/mcp"');
  });
});
