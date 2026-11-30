import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { convertV4MiniflareOptions, Miniflare } from "miniflare";
import { afterAll, beforeAll, expect, test } from "vite-plus/test";
import { checkMcpToolList, mcpReport, normalizeSession } from "../dist/index.mjs";
import { MCP_ANSWER_CAUSES } from "../src/answers/causes.ts";
import { mcpSessionFixtures } from "../src/session-fixtures.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const fixtures = ["context7", "deepwiki", "nuxt", "edge"] as const;
const read = (fixture: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/${fixture}.json`, import.meta.url), "utf8"));

const ADVICE_RULES = [
  "answer/raw-http-error",
  "answer/error-no-next-step",
  "answer/text-structured-mismatch",
  "list/no-instructions",
  "list/description-no-when",
  "list/output-dotted-keys",
  "list/output-mixed-keys",
  "list/output-open-object",
  "list/concept-spellings",
];

let worker: Miniflare;

beforeAll(async () => {
  if (!existsSync(`${root}/dist/index.mjs`))
    throw new Error("Build @loadsheet/mcp first: pnpm --filter @loadsheet/mcp build");
  worker = new Miniflare(
    convertV4MiniflareOptions({
      modulesRoot: root,
      modules: ["test/workerd/worker.mjs", "dist/index.mjs"].map((path) => ({
        type: "ESModule" as const,
        path: `${root}/${path}`,
      })),
      // No nodejs_compat: the package must run on workerd's web APIs alone.
      compatibilityDate: "2026-11-01",
      // Stands in for an MCP server, so the default `fetch` runs inside workerd.
      outboundService: async (request) => {
        const message = (await request.json()) as { id?: number; method: string };
        if (message.id === undefined) return new Response(null, { status: 202 });
        const list = read(new URL(request.url).hostname.split(".")[0]!);
        const result = message.method === "initialize" ? list.initialize : { tools: list.tools };
        return Response.json({ jsonrpc: "2.0", id: message.id, result });
      },
    }),
  );
  await worker.ready;
}, 60_000);

afterAll(() => worker?.dispose());

async function inWorkerd(body: unknown): Promise<unknown> {
  const response = await worker.dispatchFetch("http://worker/", {
    method: "POST",
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

for (const fixture of fixtures) {
  test(`workerd checks the ${fixture} tools/list as Node does`, async () => {
    const list = read(fixture);
    const options = { serverName: fixture, url: "https://mcp.example.com/mcp" };
    const node = checkMcpToolList(list, options);
    expect(node.length).toBeGreaterThan(0);
    expect(await inWorkerd({ list, options })).toEqual(node);
  });
}

for (const [name, session] of Object.entries(mcpSessionFixtures)) {
  test(`workerd reports the ${name} session's answers as Node does`, async () => {
    const options = { url: "https://mcp.example.com/mcp" };
    const node = mcpReport(normalizeSession(session), options);
    expect(await inWorkerd({ session, options })).toEqual(JSON.parse(JSON.stringify(node)));
  });
}

test("the workerd sessions trip every answer cause and advice rule", () => {
  const reports = Object.values(mcpSessionFixtures).map((session) =>
    mcpReport(normalizeSession(session)),
  );
  const answers = reports.flatMap((report) => report.answers);
  expect(new Set(answers.flatMap((answer) => answer.causes.map((c) => c.cause)))).toEqual(
    new Set(MCP_ANSWER_CAUSES),
  );
  const rules = new Set(
    [...reports.flatMap((r) => r.advice), ...answers.flatMap((a) => a.advice)].map((a) => a.rule),
  );
  expect(rules).toEqual(new Set(ADVICE_RULES));
});

test("workerd reads a tools/list with the global fetch", async () => {
  expect(await inWorkerd({ url: "https://nuxt.example.com/mcp" })).toEqual(read("nuxt"));
});

test("workerd builds a PKCE S256 sign-in with Web Crypto", async () => {
  const discovery = {
    resource: "https://mcp.example.com/mcp",
    resourceMetadata: {
      resource: "https://mcp.example.com/mcp",
      authorization_servers: ["https://auth.example.com"],
    },
    authorizationServer: {
      issuer: "https://auth.example.com",
      authorization_endpoint: "https://auth.example.com/authorize",
      token_endpoint: "https://auth.example.com/token",
      code_challenge_methods_supported: ["S256"],
      client_id_metadata_document_supported: true,
    },
  };
  const begin = {
    redirectUri: "https://loadsheet.dev/mcp",
    clientName: "loadsheet",
    clientMetadataUrl: "https://loadsheet.dev/oauth/web-client.json",
  };
  const { url, pending } = (await inWorkerd({ discovery, begin })) as {
    url: string;
    pending: { verifier: string };
  };
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(pending.verifier));
  expect(new URL(url).searchParams.get("code_challenge")).toBe(
    Buffer.from(digest).toString("base64url"),
  );
});
