import { defineHandler } from "nitro/h3";
import { answerMcpFixture, findMcpFixture } from "../../../utils/mcp-fixtures";

/** `/api/fixtures/mcp/answers`: the demo shop whose answers trip the answer checks. */
export default defineHandler((event) => answerMcpFixture(findMcpFixture("answers"), event.req));
