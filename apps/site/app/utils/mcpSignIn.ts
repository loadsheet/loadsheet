import {
  beginMcpAuthorization,
  discoverMcpAuthorization,
  fetchMcpToolList,
  finishMcpAuthorization,
  McpAuthError,
  McpFetchError,
  mcpReport,
  type McpAuthDiscovery,
} from "@loadsheet/mcp";
import type { McpCheck } from "@loadsheet/ui";
import {
  SIGN_IN_KEY,
  SIGN_IN_MAX_AGE_MS,
  type SignInStorage,
  type StoredSignIn,
} from "./mcpSignInStore";

/**
  Signing in to an MCP server from the visitor's own browser, for the MCP check page. Every request here goes from the
  tab straight to the MCP server and its authorization server; none goes to loadsheet.dev. sessionStorage holds only
  the pending sign-in (the PKCE verifier, never a token) while the browser is away at the authorization server, and the
  access token lives in this module's memory for the page's life, so sample calls can reuse it: never in storage, a
  cookie or the URL, and gone on reload. The page loads this module only when a server asks for a sign-in, so it stays
  out of the main bundle.
*/

/** The only origin whose client metadata document the authorization server can fetch and match. */
export const SITE_ORIGIN = "https://loadsheet.dev";
export const WEB_CLIENT_URL = `${SITE_ORIGIN}/oauth/web-client.json`;
const CLIENT_INFO = { name: "loadsheet.dev", version: "1" };

/** Each signed-in server's access token, by the URL it was read at. Only `signedInHeaders` hands one out. */
const tokens = new Map<string, string>();

/** The `authorization` header for a server this tab signed in to, for sample calls; undefined when it didn't. */
export function signedInHeaders(url: string): Record<string, string> | undefined {
  const token = tokens.get(url);
  return token ? { authorization: `Bearer ${token}` } : undefined;
}

export interface SignInEnv {
  /** The page's `location.origin`. */
  origin: string;
  storage: SignInStorage;
  fetch?: typeof globalThis.fetch;
}

export type SignInProbe =
  | { state: "ready"; discovery: McpAuthDiscovery }
  | { state: "blocked" | "no-oauth" };

/**
  Whether this browser can sign in to `url`: it sends `initialize` itself, reads the 401's challenge when CORS lets it,
  and discovers the authorization server. Any request the network or CORS blocks, or a server this page can't register
  with, makes it `blocked`.
*/
export async function probeSignIn(url: string, env: SignInEnv): Promise<SignInProbe> {
  const fetch = env.fetch;
  let wwwAuthenticate: string | undefined;
  try {
    await fetchMcpToolList(url, {
      clientInfo: CLIENT_INFO,
      timeout: 10_000,
      deadline: 15_000,
      ...(fetch ? { fetch } : {}),
    });
  } catch (error) {
    if (!(error instanceof McpFetchError)) throw error;
    if (error.status !== 401 && error.status !== 403) return { state: "blocked" };
    wwwAuthenticate = error.wwwAuthenticate;
  }
  let discovery: McpAuthDiscovery;
  try {
    discovery = await discoverMcpAuthorization(url, {
      ...(wwwAuthenticate ? { wwwAuthenticate } : {}),
      ...(fetch ? { fetch } : {}),
    });
  } catch (error) {
    if (error instanceof McpAuthError && error.code === "no-oauth") return { state: "no-oauth" };
    if (error instanceof McpAuthError || error instanceof TypeError) return { state: "blocked" };
    throw error;
  }
  const server = discovery.authorizationServer;
  const cimd = server.client_id_metadata_document_supported === true && env.origin === SITE_ORIGIN;
  return cimd || server.registration_endpoint
    ? { state: "ready", discovery }
    : { state: "blocked" };
}

/**
  Registers when it must, keeps the pending sign-in in sessionStorage, and returns the authorization URL to open.
  The client metadata URL goes only from loadsheet.dev itself; a preview or local copy registers dynamically.
*/
export async function beginSignIn(
  url: string,
  command: string,
  discovery: McpAuthDiscovery,
  env: SignInEnv,
  tokenCommand?: string,
): Promise<{ state: "redirect"; url: string } | { state: "blocked" }> {
  let begun: Awaited<ReturnType<typeof beginMcpAuthorization>>;
  try {
    begun = await beginMcpAuthorization(discovery, {
      redirectUri: `${env.origin}/mcp`,
      clientName: "loadsheet.dev",
      ...(env.origin === SITE_ORIGIN ? { clientMetadataUrl: WEB_CLIENT_URL } : {}),
      ...(env.fetch ? { fetch: env.fetch } : {}),
    });
  } catch (error) {
    if (error instanceof McpAuthError) return { state: "blocked" };
    throw error;
  }
  const stored: StoredSignIn = {
    pending: begun.pending,
    url,
    command,
    ...(tokenCommand ? { tokenCommand } : {}),
    expires: Date.now() + SIGN_IN_MAX_AGE_MS,
  };
  env.storage.setItem(SIGN_IN_KEY, JSON.stringify(stored));
  return { state: "redirect", url: begun.url };
}

export type SignInOutcome =
  | { state: "done"; report: McpCheck }
  | { state: "ready"; message: string }
  | { state: "manual-token"; message: string }
  | { state: "blocked"; message?: string };

/**
  Exchanges the callback's code for a token, reads the server with it, checks the tools here in the tab, and keeps the
  token for `signedInHeaders`. A refused, stale or mismatched sign-in goes back to `ready` to try again; a request the
  network or CORS blocks is `blocked`.
*/
export async function finishSignIn(
  stored: StoredSignIn,
  params: URLSearchParams,
  env: Pick<SignInEnv, "fetch">,
): Promise<SignInOutcome> {
  const fetch = env.fetch ? { fetch: env.fetch } : {};
  try {
    if (Date.now() > stored.expires)
      throw new McpAuthError("This sign-in expired; start it again.", "expired");
    const token = await finishMcpAuthorization(stored.pending, params, fetch);
    const list = await fetchMcpToolList(stored.url, {
      clientInfo: CLIENT_INFO,
      headers: { authorization: `Bearer ${token.accessToken}` },
      ...fetch,
    });
    tokens.set(stored.url, token.accessToken);
    return { state: "done", report: { ...mcpReport(list, { url: stored.url }), signedIn: true } };
  } catch (error) {
    if (error instanceof McpAuthError) {
      if (error.code === "issuer-mismatch")
        return { state: "manual-token", message: error.message };
      const again = AGAIN[error.code];
      return again ? { state: "ready", message: again } : { state: "blocked" };
    }
    if (error instanceof McpFetchError) return { state: "blocked" };
    throw error;
  }
}

const AGAIN: Partial<Record<McpAuthError["code"], string>> = {
  denied: "The sign-in was declined.",
  expired: "The sign-in took too long. Start it again.",
  "state-mismatch": "That sign-in didn't match this tab. Start it again.",
};

export type SignInEvent = "oauth-ready" | "oauth-blocked" | "oauth-done" | "oauth-failed";

/** Counts how a sign-in went on loadsheet.dev: the event name and nothing else. Failures are ignored. */
export function countSignIn(event: SignInEvent, fetch = globalThis.fetch): void {
  fetch("/api/mcp/event", {
    method: "POST",
    referrerPolicy: "no-referrer",
    keepalive: true,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ event }),
  }).catch(() => {});
}
