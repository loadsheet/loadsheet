import { HTTPError, defineHandler } from "nitro/h3";
import { requireRateLimit } from "vite-hub/rate-limit";
import { McpScanError, clientKey, countMcpEvent, parseMcpEvent } from "#server/utils/mcp";

/**
  `POST /api/mcp/event` with `{ event }`: the MCP page says how a sign-in in the visitor's browser went (`oauth-ready`,
  `oauth-blocked`, `oauth-done` or `oauth-failed`), and today's count for that name goes up by one. Any other field is
  refused, so no URL, host or tool name reaches loadsheet.dev this way.
*/
export default defineHandler(async (event) => {
  event.res.headers.set("cache-control", "no-store");
  await requireRateLimit({ headers: event.req.headers }, "mcp-event", {
    key: clientKey(event),
    limit: 10,
    window: "1m",
  });
  try {
    const text = await event.req.text();
    if (text.length > 256) throw new McpScanError("too-large", "Send only { event }.");
    let body: unknown;
    try {
      body = JSON.parse(text);
    } catch {
      throw new McpScanError("invalid-input", "The request body isn't JSON.");
    }
    countMcpEvent(event, parseMcpEvent(body));
    event.res.status = 204;
    return null;
  } catch (error) {
    if (!(error instanceof McpScanError)) throw error;
    throw new HTTPError({
      status: error.status,
      message: error.message,
      body: { error: error.code },
    });
  }
});
