import { defineHandler } from "nitro/h3";
import { answerMcpFixture, findMcpFixture } from "../../../utils/mcp-fixtures";

/** `/api/fixtures/mcp/control`: the fixture server with only the clean `probe_control` tool. */
export default defineHandler((event) => answerMcpFixture(findMcpFixture("control"), event.req));
