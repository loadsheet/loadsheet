<script setup lang="ts">
import { Mcp, type McpCheck, mcpUrl, shortUrl } from "@loadsheet/ui";
import { useEventListener } from "@vueuse/core";
import { useMcpCheck } from "~/utils/mcpCheck";

definePageMeta({ name: "mcp" });

/**
  `/mcp?url=<server URL>` is the shareable link to a report: opening it checks that server again, live, and checking
  one from the input puts its URL in the query. A `#MCP0001-get-blog-post` fragment points at one diagnostic (the
  view handles it). Stored snapshots will live at `/mcp/r/<id>`.

  A server that answers 401 with an OAuth challenge can be signed in to from this tab (`utils/mcpSignIn.ts`, loaded
  only then; the steps are in `utils/mcpCheck.ts`): the authorization server sends the browser back to
  `/mcp?code=…&state=…`, the page swaps that for `?url=` before it exchanges the code, and it reads and checks the
  server here. Nothing about that read, neither the URL nor the tool list nor the token, goes to `/api/mcp`. The token
  stays in that module's memory for the page's life, so the visitor can sample calls with it.

  A pasted session is checked in this tab by `utils/mcpLocal.ts` and drops `?url=` from the address bar. Sample calls
  to a checked server's read-only tools go from this tab too (`mcpLocal.ts`); the Worker never calls a tool.
*/
const route = useRoute();
const requestUrl = useRequestURL();
const queried = () => {
  const q = route.query.url;
  return mcpUrl((Array.isArray(q) ? q[0] : q) ?? "");
};

const {
  url,
  pending,
  result,
  error,
  signIn,
  refused,
  sampling,
  samplePreview,
  previewRefused,
  sampleFailed,
  canSample,
  scan,
  paste,
  sample,
  cancelSample,
  startSignIn,
  returned,
  pageShown,
} = useMcpCheck(
  {
    scan: (next) => $fetch<McpCheck>("/api/mcp", { method: "POST", body: { url: next } }),
    load: () => import("~/utils/mcpSignIn"),
    local: () => import("~/utils/mcpLocal"),
    // The sign-in needs the Storage itself, read when a sign-in starts or returns so a blocked one throws there.
    // doctor-disable-next-line nuxt/hydration/no-browser-global-in-universal-code -- useMcpCheck calls env() only from the sign-in steps, which run in the browser
    // doctor-disable-next-line vueuse/prefer-use-storage -- the sign-in keeps its own state in the raw Storage, and a blocked one must throw where the sign-in starts
    env: () => ({ origin: requestUrl.origin, storage: window.sessionStorage }),
    replaceQuery: (query) => void navigateTo({ query }, { replace: true }),
    assign: (next) => void navigateTo(next, { external: true }),
  },
  queried(),
);

const description =
  "Paste an MCP server's URL and see what Claude, ChatGPT, Cursor and 6 other clients do with its tools, worst problem first.";
const server = computed(() => (url.value ? shortUrl(url.value) : ""));
useSeoMeta({
  title: () =>
    server.value
      ? `${server.value} in every MCP client · loadsheet`
      : "Check an MCP server in every client · loadsheet",
  description,
  ogTitle: () =>
    server.value
      ? `Does ${server.value} work in every MCP client?`
      : "Does your MCP server work in every client?",
  ogDescription: description,
});

useEventListener("pageshow", pageShown);
onMounted(() => {
  const params = requestUrl.searchParams;
  if (params.has("state") && (params.has("code") || params.has("error"))) returned(params);
  else if (url.value) void scan(url.value);
});
// Back and forward between checks, or a link to another server's report.
watch(queried, (next) => {
  if (next && next !== url.value) void scan(next);
});

/** What an authorization server's redirect adds to the query, which a check never carries on. */
const CALLBACK_PARAMS = new Set([
  "code",
  "state",
  "iss",
  "error",
  "error_description",
  "error_uri",
]);

/** A check from the input: its URL goes into the address bar, which drops the old fragment, then it runs. */
function check(next: string) {
  if (next !== queried()) {
    const kept = Object.entries(route.query).filter(([name]) => !CALLBACK_PARAMS.has(name));
    void navigateTo({ query: { ...Object.fromEntries(kept), url: next } }, { replace: true });
  }
  void scan(next);
}

/** A pasted session names no server, so the address bar loses its `?url=` and the old fragment. */
function pasted(text: string) {
  const kept = Object.entries(route.query).filter(
    ([name]) => name !== "url" && !CALLBACK_PARAMS.has(name),
  );
  void navigateTo({ query: Object.fromEntries(kept) }, { replace: true });
  void paste(text);
}
</script>

<template>
  <Mcp
    :url="url"
    :pending="pending"
    :result="result"
    :error="error"
    :sign-in="signIn"
    :refused="refused"
    :can-sample="canSample"
    :sampling="sampling"
    :sample-preview="samplePreview"
    :preview-refused="previewRefused"
    :sample-failed="sampleFailed"
    @check="check"
    @paste="pasted"
    @sign-in="startSignIn"
    @sample="sample"
    @cancel-sample="cancelSample"
  />
</template>
