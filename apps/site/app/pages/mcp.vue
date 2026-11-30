<script setup lang="ts">
import type { McpAuthDiscovery } from "@loadsheet/mcp";
import {
  Mcp,
  type McpCheck,
  type McpCheckError,
  type McpSignIn,
  mcpUrl,
  shortUrl,
} from "@loadsheet/ui";

definePageMeta({ name: "mcp" });

/**
  `/mcp?url=<server URL>` is the shareable link to a report: opening it checks that server again, live, and checking
  one from the input puts its URL in the query. A `#MCP0001-get-blog-post` fragment points at one diagnostic (the
  view handles it). Stored snapshots will live at `/mcp/r/<id>`.

  A server that answers 401 with an OAuth challenge can be signed in to from this tab (`utils/mcpSignIn.ts`, loaded
  only then): the authorization server sends the browser back to `/mcp?code=…&state=…`, the page swaps that for
  `?url=` before it exchanges the code, and it reads and checks the server here. Nothing about that read, neither the
  URL nor the tool list nor the token, goes to `/api/mcp`.
*/
const route = useRoute();
const router = useRouter();
const queried = () => {
  const q = route.query.url;
  return mcpUrl((Array.isArray(q) ? q[0] : q) ?? "");
};

const url = ref(queried());
const pending = ref(!!url.value);
const result = ref<McpCheck>();
const error = ref<McpCheckError>();
const signIn = ref<McpSignIn>();
let discovery: McpAuthDiscovery | undefined;
let run = 0;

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

const signInEnv = () => ({ origin: location.origin, storage: sessionStorage });
const loadSignIn = () => import("~/utils/mcpSignIn");

onMounted(() => {
  const params = new URLSearchParams(location.search);
  if (params.has("state") && (params.has("code") || params.has("error"))) void returned(params);
  else if (url.value) void scan(url.value);
});
// Back and forward between checks, or a link to another server's report.
watch(queried, (next) => {
  if (next && next !== url.value) void scan(next);
});

/** A check from the input: its URL goes into the address bar, which drops the old fragment, then it runs. */
function check(next: string) {
  if (next !== queried()) void router.replace({ query: { ...route.query, url: next } });
  void scan(next);
}

async function scan(next: string) {
  const id = ++run;
  url.value = next;
  pending.value = true;
  result.value = error.value = signIn.value = discovery = undefined;
  try {
    const r = await $fetch<McpCheck>("/api/mcp", { method: "POST", body: { url: next } });
    if (id === run) result.value = r;
  } catch (e) {
    if (id !== run) return;
    const res = e as {
      status?: number;
      data?: {
        error?: string;
        message?: string;
        command?: string;
        status?: number;
        oauth?: boolean;
      };
    };
    const body = res.data ?? {};
    // With a sign-in on offer, the view's line under the button is for what a sign-in said, not the API's message.
    error.value = {
      code: res.status === 429 ? "rate-limited" : (body.error ?? "unknown"),
      ...(body.message && !body.oauth ? { message: body.message } : {}),
      ...(body.command ? { command: body.command } : {}),
      ...(body.status ? { status: body.status } : {}),
      ...(body.oauth ? { oauth: true } : {}),
    };
    if (error.value.oauth) void probe(id, next);
  } finally {
    if (id === run) pending.value = false;
  }
}

/** Whether this browser can sign in to the server itself: CORS lets it through and it can register. */
async function probe(id: number, server: string) {
  signIn.value = "checking";
  const { countSignIn, probeSignIn } = await loadSignIn();
  const found = await probeSignIn(server, signInEnv()).catch(() => ({ state: "blocked" as const }));
  if (id !== run) return;
  discovery = found.state === "ready" ? found.discovery : undefined;
  signIn.value = found.state;
  countSignIn(found.state === "ready" ? "oauth-ready" : "oauth-blocked");
}

async function startSignIn() {
  const id = run;
  const server = url.value;
  const command = error.value?.command;
  if (!discovery || !command) return;
  signIn.value = "signing-in";
  const { beginSignIn, countSignIn } = await loadSignIn();
  const begun = await beginSignIn(server, command, discovery, signInEnv()).catch(() => ({
    state: "blocked" as const,
  }));
  if (id !== run) return;
  if (begun.state === "redirect") return location.assign(begun.url);
  signIn.value = "blocked";
  countSignIn("oauth-blocked");
}

/**
  Back from the authorization server. The pending sign-in leaves sessionStorage and the code leaves the address bar
  before the exchange; the token is used for one read in this tab and dropped.
*/
async function returned(params: URLSearchParams) {
  const id = ++run;
  pending.value = true;
  const { countSignIn, finishSignIn, takeSignIn } = await loadSignIn();
  const stored = takeSignIn(sessionStorage);
  url.value = stored?.url ?? "";
  void router.replace({ query: stored ? { url: stored.url } : {} });
  if (!stored) {
    pending.value = false;
    return;
  }
  const outcome = await finishSignIn(stored, params, {}).catch(() => ({
    state: "blocked" as const,
  }));
  if (id !== run) return;
  pending.value = false;
  if (outcome.state === "done") {
    result.value = outcome.report;
    countSignIn("oauth-done");
    return;
  }
  if (outcome.state === "blocked") {
    error.value = { code: "auth-required", command: stored.command, oauth: true };
    signIn.value = "blocked";
    countSignIn("oauth-blocked");
    return;
  }
  error.value = {
    code: "auth-required",
    command: stored.command,
    oauth: true,
    message: outcome.message,
  };
  countSignIn("oauth-failed");
  await probe(id, stored.url);
}
</script>

<template>
  <Mcp
    :url="url"
    :pending="pending"
    :result="result"
    :error="error"
    :sign-in="signIn"
    @check="check"
    @sign-in="startSignIn"
  />
</template>
