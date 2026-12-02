import { defineHandler, getRouterParam } from "nitro/h3";
import { answerMcpFixture, findMcpFixture } from "../../../../utils/mcp-fixtures";

/**
  `/api/fixtures/mcp/<client>/<rule>`: a public MCP server whose `probe_<rule>` tool carries the problem one client rule
  describes, beside a clean `probe_control`. Stateless, no auth, and nothing about a request is logged, counted or kept.
*/
export default defineHandler((event) =>
  answerMcpFixture(
    findMcpFixture(getRouterParam(event, "client") ?? "", getRouterParam(event, "rule") ?? ""),
    event.req,
  ),
);
