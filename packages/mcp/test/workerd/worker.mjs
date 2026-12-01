// Runs the built package in workerd, with no nodejs_compat, for workerd.test.ts.
import {
  beginMcpAuthorization,
  checkMcpToolList,
  fetchMcpToolList,
  mcpReport,
  normalizeSession,
} from "../../dist/index.mjs";

export default {
  async fetch(request) {
    const { list, options, url, discovery, begin, session } = await request.json();
    if (session) return Response.json(mcpReport(normalizeSession(session), options));
    if (discovery) return Response.json(await beginMcpAuthorization(discovery, begin));
    if (url) return Response.json(await fetchMcpToolList(url));
    return Response.json(checkMcpToolList(list, options));
  },
};
