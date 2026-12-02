import { defineHandler } from "nitro/h3";
import { answerMcpFixture } from "../../../utils/mcp-fixtures";

/** Any other path under `/api/fixtures/mcp/` answers the fixtures' JSON 404, not the site's page. */
export default defineHandler((event) => answerMcpFixture(undefined, event.req));
