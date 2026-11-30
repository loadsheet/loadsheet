import type { McpAuthDiscovery } from "@loadsheet/mcp";
import type {
  McpCheck,
  McpCheckError,
  McpRefusedCall,
  McpSamplePreview,
  McpSignIn,
} from "@loadsheet/ui";
import { computed, ref } from "vue";
import type { SignInEvent, SignInOutcome, SignInProbe } from "./mcpSignIn";
import { takeSignIn, type SignInStorage, type StoredSignIn } from "./mcpSignInStore";

/** The parts of `mcpSignIn.ts` the page calls, once its chunk has loaded. */
export type SignInModule = Pick<
  typeof import("./mcpSignIn"),
  "beginSignIn" | "countSignIn" | "finishSignIn" | "probeSignIn" | "signedInHeaders"
>;

/** The parts of `mcpLocal.ts` the page calls: checking a pasted session and sampling calls, both in the tab. */
export type LocalModule = Pick<
  typeof import("./mcpLocal"),
  "checkSession" | "previewMcp" | "sampleMcp"
>;

export interface McpCheckDeps {
  /** POSTs the URL to `/api/mcp`, rejecting with `$fetch`'s error. */
  scan: (url: string) => Promise<McpCheck>;
  /** Loads `mcpSignIn.ts`, which stays out of the main bundle. */
  load: () => Promise<SignInModule>;
  /** Loads `mcpLocal.ts`, which stays out of the main bundle too. */
  local: () => Promise<LocalModule>;
  /** The page's origin and sessionStorage. Throws where the browser blocks storage. */
  env: () => { origin: string; storage: SignInStorage };
  /** Replaces the address bar's query with this one. */
  replaceQuery: (query: Record<string, string>) => void;
  /** Sends the browser to the authorization server. */
  assign: (url: string) => void;
}

const BLOCKED = { state: "blocked" } as const;

/**
  The MCP check page's state and steps. Every step takes a run id, and a step that finishes after a newer check started
  touches nothing, so a late sign-in result never overwrites the URL, the query or the report of the check after it.
  A pasted session is checked in the tab and never reaches `scan`. Sample calls go from the tab to the server, with the
  sign-in's token when the report came from one; that token never leaves `mcpSignIn.ts` except as that header.
*/
export function useMcpCheck(deps: McpCheckDeps, initialUrl: string) {
  const url = ref(initialUrl);
  const pending = ref(!!initialUrl);
  const result = ref<McpCheck>();
  const error = ref<McpCheckError>();
  const signIn = ref<McpSignIn>();
  const refused = ref<McpRefusedCall[]>();
  const sampling = ref(false);
  const samplePreview = ref<McpSamplePreview[]>();
  const previewRefused = ref<McpRefusedCall[]>();
  let sampleController: AbortController | undefined;
  const sampleFailed = ref<{ reason: string; status?: number }>();
  // A report read from a server, by the Worker or by this tab after a sign-in, not one from a paste.
  const sampleable = ref(false);
  const canSample = computed(() => sampleable.value && !!url.value && !!result.value);
  let discovery: McpAuthDiscovery | undefined;
  let run = 0;
  // oauth-ready and oauth-blocked count once per server per page load.
  const counted = new Set<string>();

  function count(module: SignInModule, event: SignInEvent, server: string) {
    if (event === "oauth-ready" || event === "oauth-blocked") {
      const key = `${event} ${server}`;
      if (counted.has(key)) return;
      counted.add(key);
    }
    module.countSignIn(event);
  }

  function env() {
    try {
      return deps.env();
    } catch {
      return undefined;
    }
  }

  const load = () => deps.load().catch(() => undefined);

  /** Clears the report and everything that came with it, for a new check. */
  function reset() {
    sampleController?.abort();
    cancelSample();
    result.value = error.value = signIn.value = discovery = undefined;
    refused.value = sampleFailed.value = undefined;
    sampleable.value = sampling.value = false;
  }

  async function scan(next: string) {
    const id = ++run;
    url.value = next;
    pending.value = true;
    reset();
    try {
      const r = await deps.scan(next);
      if (id !== run) return;
      // Sampling calls a third party's tools from this tab, so it waits for the visitor to sign in.
      result.value = r;
    } catch (e) {
      if (id !== run) return;
      const res = e as {
        status?: number;
        data?: {
          error?: string;
          message?: string;
          command?: string;
          tokenCommand?: string;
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
        ...(body.tokenCommand ? { tokenCommand: body.tokenCommand } : {}),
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
    const module = await load();
    const signInEnv = module && env();
    const found: SignInProbe =
      module && signInEnv
        ? await module.probeSignIn(server, signInEnv).catch(() => BLOCKED)
        : BLOCKED;
    if (id !== run) return;
    const tokenCommand = error.value?.tokenCommand;
    if (found.state === "no-oauth" && tokenCommand) {
      error.value = { code: "auth-required", status: error.value?.status, command: tokenCommand };
      signIn.value = undefined;
      return;
    }
    discovery = found.state === "ready" ? found.discovery : undefined;
    signIn.value = found.state === "ready" ? "ready" : "blocked";
    if (module) count(module, found.state === "ready" ? "oauth-ready" : "oauth-blocked", server);
  }

  async function startSignIn() {
    const id = run;
    const server = url.value;
    const command = error.value?.command;
    const tokenCommand = error.value?.tokenCommand;
    const found = discovery;
    if (!found || !command) return;
    signIn.value = "signing-in";
    const module = await load();
    const signInEnv = module && env();
    const begun =
      module && signInEnv
        ? await module
            .beginSignIn(server, command, found, signInEnv, tokenCommand)
            .catch(() => BLOCKED)
        : BLOCKED;
    if (id !== run) return;
    if (begun.state === "redirect") return deps.assign(begun.url);
    signIn.value = "blocked";
    if (module) count(module, "oauth-blocked", server);
  }

  /**
    Back from the authorization server. Before anything loads, the pending sign-in leaves sessionStorage and the code
    leaves the address bar. A callback whose state isn't this tab's pending sign-in is dropped and changes nothing.
  */
  function returned(params: URLSearchParams) {
    const id = ++run;
    let stored: StoredSignIn | undefined;
    try {
      stored = takeSignIn(deps.env().storage, params.get("state"));
    } catch {
      stored = undefined;
    }
    url.value = stored?.url ?? "";
    deps.replaceQuery(stored ? { url: stored.url } : {});
    pending.value = !!stored;
    if (!stored) return;
    // The sign-in started from a ready server, counted on the page that sent the browser away.
    counted.add(`oauth-ready ${stored.url}`);
    void finish(id, stored, params);
  }

  async function finish(id: number, stored: StoredSignIn, params: URLSearchParams) {
    const module = await load();
    const outcome: SignInOutcome = module
      ? await module.finishSignIn(stored, params, {}).catch(() => BLOCKED)
      : BLOCKED;
    if (id !== run) return;
    pending.value = false;
    if (outcome.state === "done") {
      result.value = outcome.report;
      sampleable.value = true;
      module?.countSignIn("oauth-done");
      return;
    }
    if (outcome.state === "manual-token" && stored.tokenCommand) {
      error.value = {
        code: "auth-required",
        command: stored.tokenCommand,
        message: outcome.message,
      };
      signIn.value = undefined;
      if (module) count(module, "oauth-blocked", stored.url);
      return;
    }
    if (outcome.state === "blocked" || outcome.state === "manual-token") {
      error.value = {
        code: "auth-required",
        command: stored.command,
        ...(stored.tokenCommand ? { tokenCommand: stored.tokenCommand } : {}),
        oauth: true,
        ...("message" in outcome ? { message: outcome.message } : {}),
      };
      signIn.value = "blocked";
      if (module) count(module, "oauth-blocked", stored.url);
      return;
    }
    error.value = {
      code: "auth-required",
      command: stored.command,
      ...(stored.tokenCommand ? { tokenCommand: stored.tokenCommand } : {}),
      oauth: true,
      message: outcome.message,
    };
    module?.countSignIn("oauth-failed");
    await probe(id, stored.url);
  }

  /**
    Checks a pasted tools/list or session in the tab: no URL, no request to loadsheet.dev, and nothing to sample, since
    a paste names no server.
  */
  async function paste(text: string) {
    const id = ++run;
    url.value = "";
    reset();
    pending.value = true;
    const module = await deps.local().catch(() => undefined);
    if (id !== run) return;
    pending.value = false;
    if (!module) {
      error.value = { code: "unknown" };
      return;
    }
    try {
      result.value = module.checkSession(text);
    } catch (e) {
      if (!(e instanceof TypeError)) throw e;
      error.value = { code: "invalid-session", message: e.message };
    }
  }

  /** Read a preview without calling tools, or use it once to dispatch only selected calls. */
  async function sample(selected?: string[]) {
    if (!canSample.value || sampling.value) return;
    if (selected && !samplePreview.value) return;
    const approved = samplePreview.value?.filter((call) => selected?.includes(call.name));
    if (selected && !approved?.length) return;
    const declined: McpRefusedCall[] = (samplePreview.value ?? [])
      .filter((call) => selected && !selected.includes(call.name))
      .map(({ name }) => ({ name, reason: "not-selected" }));
    const skipped = previewRefused.value ?? [];
    cancelSample();
    const id = run;
    const server = url.value;
    const before = result.value!;
    sampling.value = true;
    sampleFailed.value = undefined;
    const controller = new AbortController();
    sampleController = controller;
    const module = await deps.local().catch(() => undefined);
    const headers = before.signedIn ? (await load())?.signedInHeaders(server) : undefined;
    if (id !== run) return;
    const options = { headers, signal: controller.signal };
    const outcome =
      module && headers
        ? await (
            approved?.length
              ? module.sampleMcp(server, approved, options)
              : module.previewMcp(server, options)
          ).catch(() => undefined)
        : undefined;
    if (id !== run) return;
    sampleController = undefined;
    sampling.value = false;
    if (!outcome || outcome.state === "failed") {
      sampleFailed.value = outcome
        ? { reason: outcome.reason, ...(outcome.status ? { status: outcome.status } : {}) }
        : { reason: "unknown" };
      return;
    }
    if (outcome.state === "ready") {
      samplePreview.value = outcome.calls;
      previewRefused.value = outcome.refused;
      return;
    }
    result.value = {
      ...outcome.report,
      ...(before.ci ? { ci: before.ci } : {}),
      ...(before.signedIn ? { signedIn: true } : {}),
    };
    refused.value = [...skipped, ...declined, ...outcome.refused];
  }

  function cancelSample() {
    samplePreview.value = undefined;
    previewRefused.value = undefined;
  }

  /** Back from the authorization server through the browser's Back button, with the page restored as it was left. */
  function pageShown(event: { persisted: boolean }) {
    if (event.persisted && signIn.value === "signing-in") signIn.value = "ready";
  }

  return {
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
  };
}
