import { H3 } from "nitro/h3";
import { expect, test, vi } from "vite-plus/test";
import mcpPage from "../server/middleware/mcp-page.ts";

vi.mock("nitro/services", () => ({
  fetchService: async () =>
    new Response("<html></html>", { headers: { "content-type": "text/html" } }),
}));

const app = new H3().use(mcpPage).all("/mcp", () => ({ server: "docs" }));

test.each(["?url=https%3A%2F%2Fmcp.example.com%2Fmcp%3Fprivate%3D1", "?code=secret&state=pending"])(
  "the initial MCP HTML response suppresses referrers for %s",
  async (query) => {
    const response = await app.fetch(
      new Request(`https://loadsheet.dev/mcp${query}`, {
        headers: { accept: "text/html" },
      }),
    );
    expect(response.headers.get("content-type")).toBe("text/html");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  },
);

test("the docs MCP server still handles non-HTML requests", async () => {
  const response = await app.fetch(
    new Request("https://loadsheet.dev/mcp", {
      headers: { accept: "text/event-stream" },
    }),
  );
  expect(await response.json()).toEqual({ server: "docs" });
});
