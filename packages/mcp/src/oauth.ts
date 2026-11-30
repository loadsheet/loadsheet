// The OAuth client an MCP server that answers 401 asks for (MCP authorization, 2025-11-25):
// RFC 9728 resource metadata, RFC 8414 / OIDC server metadata, CIMD or RFC 7591 registration,
// PKCE S256, RFC 8707 `resource` and RFC 9207 `iss`. Only `fetch` and Web Crypto, so it runs in
// browsers, Workers and Node alike.
import { parseMcpEndpoint } from "./endpoint.ts";

/**
 * Why sign-in stopped: `no-oauth` when the server publishes no resource metadata, `no-s256` when
 * the authorization server doesn't offer PKCE S256, `no-registration` when it takes neither a
 * client metadata URL nor dynamic registration, `invalid-metadata` for metadata that doesn't
 * match the server or isn't https, `state-mismatch` and `issuer-mismatch` for a callback that
 * doesn't belong to this sign-in, `expired` past `maxAgeMs`, `denied` when the user refused,
 * `failed` for any other refusal, `network` when a request couldn't be sent, which is how a
 * browser reports a CORS block, and `timeout` when a request got no complete answer within `timeout`.
 */
export type McpAuthErrorCode =
  | "no-oauth"
  | "no-s256"
  | "no-registration"
  | "invalid-metadata"
  | "state-mismatch"
  | "issuer-mismatch"
  | "expired"
  | "denied"
  | "failed"
  | "network"
  | "timeout";

/** A sign-in failure. Its message never holds a token, an authorization code or the PKCE verifier. */
export class McpAuthError extends Error {
  readonly code: McpAuthErrorCode;
  /** The HTTP status of the answer that failed, when there was one. */
  readonly status: number | undefined;
  /** The OAuth `error` code the authorization server sent. */
  readonly oauthError: string | undefined;
  /** The OAuth `error_description` the authorization server sent. */
  readonly oauthErrorDescription: string | undefined;
  constructor(
    message: string,
    code: McpAuthErrorCode,
    details: { status?: number; oauthError?: string; oauthErrorDescription?: string } = {},
  ) {
    super(message);
    this.name = "McpAuthError";
    this.code = code;
    this.status = details.status;
    this.oauthError = details.oauthError;
    this.oauthErrorDescription = details.oauthErrorDescription;
  }
}

export interface McpAuthChallenge {
  scheme: string;
  /** Auth-params by lowercase name, such as `resource_metadata`, `scope` and `error`. */
  params: Record<string, string>;
}

/** RFC 9728 protected resource metadata. */
export interface McpProtectedResourceMetadata {
  resource: string;
  authorization_servers: string[];
  scopes_supported?: string[];
  [field: string]: unknown;
}

/** RFC 8414 authorization server metadata, or the OIDC discovery document. */
export interface McpAuthorizationServerMetadata {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  registration_endpoint?: string;
  code_challenge_methods_supported?: string[];
  client_id_metadata_document_supported?: boolean;
  authorization_response_iss_parameter_supported?: boolean;
  scopes_supported?: string[];
  [field: string]: unknown;
}

export interface McpAuthDiscovery {
  /** The resource the token is for, sent as RFC 8707 `resource`. */
  resource: string;
  resourceMetadata: McpProtectedResourceMetadata;
  authorizationServer: McpAuthorizationServerMetadata;
  /** The scopes the 401 challenge asked for, else the resource's `scopes_supported`. */
  scopes?: string[];
}

/** What `finishMcpAuthorization` needs from `beginMcpAuthorization`. JSON-serialisable. */
export interface McpPendingAuthorization {
  verifier: string;
  state: string;
  clientId: string;
  redirectUri: string;
  tokenEndpoint: string;
  issuer: string;
  /** A dynamically registered redirect URI dedicated to this issuer. */
  issuerSpecificRedirect?: boolean;
  resource: string;
  createdAt: number;
}

export interface McpAuthToken {
  accessToken: string;
  tokenType: "Bearer";
  expiresIn?: number;
  scope?: string;
}

interface RequestOptions {
  /** Sends every request. @default globalThis.fetch */
  fetch?: typeof globalThis.fetch;
  /** Aborts each request, its body included, after this many milliseconds. @default 10_000 */
  timeout?: number;
  /** Aborts every request when it aborts. */
  signal?: AbortSignal;
}

/** The most bytes read from any one metadata, registration or token response. */
const MAX_BODY_BYTES = 256 * 1024;

export interface DiscoverMcpAuthorizationOptions extends RequestOptions {
  /** The `WWW-Authenticate` header of the server's 401, such as `McpFetchError.wwwAuthenticate`. */
  wwwAuthenticate?: string;
}

export interface BeginMcpAuthorizationOptions extends RequestOptions {
  /** Where the authorization server sends the browser back: https, or http on a loopback host. */
  redirectUri: string;
  /** The `client_name` a dynamic registration sends. */
  clientName: string;
  /** An https client ID metadata document, used as `client_id` when the server supports CIMD. */
  clientMetadataUrl?: string;
  /** Space-separated scopes. @default the discovery's `scopes` */
  scope?: string;
}

export interface FinishMcpAuthorizationOptions extends RequestOptions {
  /** The actual callback URL observed by the client, required for issuer-specific redirects. */
  callbackUrl?: string;
  /** How long a pending sign-in stays valid. @default 600_000 */
  maxAgeMs?: number;
}

const TOKEN_CHARS = /[!#$%&'*+.^_`|~0-9A-Za-z-]/;

/** Returns the Bearer challenge of a `WWW-Authenticate` header, or undefined when it has none. */
export function parseWwwAuthenticate(header: string): McpAuthChallenge | undefined {
  let pos = 0;
  const skip = (chars: RegExp) => {
    while (pos < header.length && chars.test(header[pos]!)) pos++;
  };
  const token = () => {
    const start = pos;
    while (pos < header.length && TOKEN_CHARS.test(header[pos]!)) pos++;
    return header.slice(start, pos);
  };
  const value = () => {
    if (header[pos] !== '"') {
      const start = pos;
      while (pos < header.length && !/[\s,]/.test(header[pos]!)) pos++;
      return header.slice(start, pos);
    }
    let text = "";
    for (pos++; pos < header.length && header[pos] !== '"'; pos++) {
      if (header[pos] === "\\") pos++;
      text += header[pos] ?? "";
    }
    pos++;
    return text;
  };
  while (pos < header.length) {
    skip(/[\s,]/);
    const scheme = token();
    if (!scheme) {
      pos++;
      continue;
    }
    const params: Record<string, string> = {};
    for (;;) {
      skip(/[\s,]/);
      const start = pos;
      const name = token();
      skip(/[ \t]/);
      if (!name || header[pos] !== "=") {
        pos = start;
        break;
      }
      pos++;
      skip(/[ \t]/);
      params[name.toLowerCase()] = value();
    }
    if (scheme.toLowerCase() === "bearer") return { scheme, params };
  }
}

/**
 * Finds how to sign in to an MCP server: its protected resource metadata (from the 401's
 * `resource_metadata`, else the well-known URLs) and its authorization server's metadata.
 * Refuses metadata for another resource or issuer, and a server without PKCE S256.
 */
export async function discoverMcpAuthorization(
  url: string | URL,
  options: DiscoverMcpAuthorizationOptions = {},
): Promise<McpAuthDiscovery> {
  const endpoint = parseMcpEndpoint(url);
  if (!endpoint) throw new TypeError("Expected an absolute HTTP(S) MCP endpoint.");
  const challenge = options.wwwAuthenticate
    ? parseWwwAuthenticate(options.wwwAuthenticate)
    : undefined;
  // http is accepted only where the MCP server itself is on loopback, as in a local test setup.
  const local = endpoint.protocol === "http:" && isLoopback(endpoint);
  if (endpoint.protocol === "http:" && !local)
    throw new McpAuthError("OAuth requires HTTPS for the MCP endpoint.", "invalid-metadata");
  const fromHeader = challenge?.params.resource_metadata;
  if (fromHeader !== undefined && !secureUrl(fromHeader, local))
    throw new McpAuthError("The 401's resource_metadata URL isn't https.", "invalid-metadata");
  const resourceMetadataUrls = fromHeader
    ? [fromHeader]
    : [
        ...new Set([
          wellKnown(endpoint, "oauth-protected-resource"),
          wellKnown(new URL("/", endpoint), "oauth-protected-resource"),
        ]),
      ];

  const found = await firstJson(resourceMetadataUrls, options);
  if (!found)
    throw new McpAuthError(
      "The server publishes no OAuth protected resource metadata.",
      "no-oauth",
    );
  const resourceMetadata = found.json as McpProtectedResourceMetadata;
  if (
    typeof resourceMetadata?.resource !== "string" ||
    !Array.isArray(resourceMetadata.authorization_servers) ||
    typeof resourceMetadata.authorization_servers[0] !== "string"
  )
    throw new McpAuthError(
      "The server's protected resource metadata names no resource or authorization server.",
      "invalid-metadata",
    );
  if (!resourceMatches(endpoint, resourceMetadata.resource))
    throw new McpAuthError(
      `The protected resource metadata is for ${resourceMetadata.resource}, not ${endpoint.origin}${endpoint.pathname}.`,
      "invalid-metadata",
    );

  const issuer = resourceMetadata.authorization_servers[0];
  const issuerUrl = secureUrl(issuer, local);
  if (!issuerUrl)
    throw new McpAuthError(`The authorization server ${issuer} isn't https.`, "invalid-metadata");
  const server = await firstJson(authorizationServerMetadataUrls(issuerUrl), options);
  if (!server)
    throw new McpAuthError(
      `The authorization server ${issuer} publishes no OAuth or OpenID metadata.`,
      "invalid-metadata",
    );
  const authorizationServer = server.json as McpAuthorizationServerMetadata;
  if (typeof authorizationServer?.issuer !== "string")
    throw new McpAuthError(`The metadata at ${server.url} names no issuer.`, "invalid-metadata");
  if (trimSlash(authorizationServer.issuer) !== trimSlash(issuer))
    throw new McpAuthError(
      `The metadata at ${server.url} is for issuer ${authorizationServer.issuer}, not ${issuer}.`,
      "issuer-mismatch",
    );
  for (const field of [
    "authorization_endpoint",
    "token_endpoint",
    "registration_endpoint",
  ] as const) {
    const value = authorizationServer[field];
    if (value === undefined && field === "registration_endpoint") continue;
    if (typeof value !== "string" || !secureUrl(value, local))
      throw new McpAuthError(
        `The authorization server's ${field} is missing or isn't https.`,
        "invalid-metadata",
      );
  }
  const methods = authorizationServer.code_challenge_methods_supported;
  if (!Array.isArray(methods) || !methods.includes("S256"))
    throw new McpAuthError(
      "The authorization server doesn't offer PKCE S256, which MCP sign-in requires.",
      "no-s256",
    );

  const scopes = challenge?.params.scope
    ? challenge.params.scope.split(" ").filter(Boolean)
    : Array.isArray(resourceMetadata.scopes_supported)
      ? resourceMetadata.scopes_supported.filter((scope) => typeof scope === "string")
      : undefined;
  return {
    resource: resourceMetadata.resource,
    resourceMetadata,
    authorizationServer,
    ...(scopes?.length ? { scopes } : {}),
  };
}

/**
 * Registers the client when it must, then builds the authorization URL to open. Keep `pending`
 * (in sessionStorage, say) for `finishMcpAuthorization`; it holds the PKCE verifier.
 */
export async function beginMcpAuthorization(
  discovery: McpAuthDiscovery,
  options: BeginMcpAuthorizationOptions,
): Promise<{ url: string; pending: McpPendingAuthorization }> {
  if (!secureUrl(options.redirectUri, true))
    throw new TypeError("redirectUri must be https, or http on 127.0.0.1 or localhost.");
  const server = discovery.authorizationServer;
  const issuerSpecificRedirect =
    server.authorization_response_iss_parameter_supported !== true &&
    !!server.registration_endpoint;
  const redirect = new URL(options.redirectUri);
  if (issuerSpecificRedirect) {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(server.issuer));
    redirect.searchParams.set("oauth_issuer", base64url(new Uint8Array(digest)));
  }
  const redirectUri = issuerSpecificRedirect ? redirect.href : options.redirectUri;
  let clientId: string;
  if (
    !issuerSpecificRedirect &&
    options.clientMetadataUrl &&
    server.client_id_metadata_document_supported === true
  ) {
    clientId = options.clientMetadataUrl;
  } else if (server.registration_endpoint) {
    clientId = await register(server.registration_endpoint, { ...options, redirectUri });
  } else {
    throw new McpAuthError(
      "The authorization server takes neither a client metadata URL nor dynamic client registration.",
      "no-registration",
    );
  }

  const verifier = randomString();
  const state = randomString();
  const challenge = base64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))),
  );
  const url = new URL(server.authorization_endpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("state", state);
  url.searchParams.set("resource", discovery.resource);
  const scope = options.scope ?? discovery.scopes?.join(" ");
  if (scope) url.searchParams.set("scope", scope);
  return {
    url: url.href,
    pending: {
      verifier,
      state,
      clientId,
      redirectUri,
      tokenEndpoint: server.token_endpoint,
      issuer: server.issuer,
      ...(issuerSpecificRedirect ? { issuerSpecificRedirect } : {}),
      resource: discovery.resource,
      createdAt: Date.now(),
    },
  };
}

/**
 * Checks the redirect's query against `pending` and exchanges its code for an access token.
 * No refresh token is returned.
 */
export async function finishMcpAuthorization(
  pending: McpPendingAuthorization,
  callbackParams: URLSearchParams | Record<string, string>,
  options: FinishMcpAuthorizationOptions = {},
): Promise<McpAuthToken> {
  const params =
    callbackParams instanceof URLSearchParams
      ? callbackParams
      : new URLSearchParams(callbackParams);
  const secrets = [pending.verifier, params.get("code") ?? ""];
  // State first: a callback that isn't this sign-in's says nothing about it, error or not.
  if (params.get("state") !== pending.state)
    throw new McpAuthError("The callback's state doesn't match this sign-in.", "state-mismatch");
  const error = params.get("error");
  if (error) throw oauthFailure(error, params.get("error_description"), secrets);
  const iss = params.get("iss");
  const expected = new URL(pending.redirectUri);
  const actual = options.callbackUrl ? new URL(options.callbackUrl) : undefined;
  const binding = expected.searchParams.get("oauth_issuer");
  const actualBindings = actual?.searchParams.getAll("oauth_issuer");
  const distinct = pending.issuerSpecificRedirect === true && binding !== null;
  const correctRedirect =
    actual?.origin === expected.origin &&
    actual.pathname === expected.pathname &&
    actualBindings?.length === 1 &&
    actualBindings[0] === binding;
  if ((distinct && !correctRedirect) || (iss === null ? !distinct : iss !== pending.issuer))
    throw new McpAuthError(
      "The callback doesn't come from the authorization server this sign-in started at.",
      "issuer-mismatch",
    );
  if (Date.now() - pending.createdAt > (options.maxAgeMs ?? 600_000))
    throw new McpAuthError("This sign-in expired; start it again.", "expired");
  const code = params.get("code");
  if (!code) throw new McpAuthError("The callback carries no authorization code.", "failed");

  const { response, signal } = await send(pending.tokenEndpoint, options, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: new URLSearchParams({
      grant_type: "authorization_code",
      code,
      redirect_uri: pending.redirectUri,
      client_id: pending.clientId,
      code_verifier: pending.verifier,
      resource: pending.resource,
    }).toString(),
    redirect: "manual",
  });
  const body = (await readJson(pending.tokenEndpoint, response, signal, options)) as
    | Record<string, unknown>
    | undefined;
  if (!response.ok) {
    if (typeof body?.error === "string")
      throw oauthFailure(body.error, body.error_description, secrets, response.status);
    throw new McpAuthError(`The token endpoint answered HTTP ${response.status}.`, "failed", {
      status: response.status,
    });
  }
  if (typeof body?.access_token !== "string" || !body.access_token)
    throw new McpAuthError("The token endpoint sent no access token.", "failed");
  if (typeof body.token_type !== "string" || body.token_type.toLowerCase() !== "bearer")
    throw new McpAuthError("The token endpoint sent a token that isn't a Bearer token.", "failed");
  return {
    accessToken: body.access_token,
    tokenType: "Bearer",
    ...(typeof body.expires_in === "number" ? { expiresIn: body.expires_in } : {}),
    ...(typeof body.scope === "string" ? { scope: body.scope } : {}),
  };
}

async function register(endpoint: string, options: BeginMcpAuthorizationOptions): Promise<string> {
  const redirect = new URL(options.redirectUri);
  // OIDC registration treats a client as "web" unless told otherwise, and servers such as better-auth
  // then refuse an http redirect even on loopback. A loopback redirect is a native app (RFC 8252).
  const native = redirect.protocol === "http:" && isLoopback(redirect);
  const { response, signal } = await send(endpoint, options, {
    method: "POST",
    headers: { "content-type": "application/json", accept: "application/json" },
    body: JSON.stringify({
      ...(native ? { application_type: "native" } : {}),
      client_name: options.clientName,
      redirect_uris: [options.redirectUri],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    }),
    redirect: "manual",
  });
  const body = (await readJson(endpoint, response, signal, options)) as
    | Record<string, unknown>
    | undefined;
  if (!response.ok) {
    if (typeof body?.error === "string")
      throw oauthFailure(body.error, body.error_description, [], response.status);
    throw new McpAuthError(
      `Dynamic client registration answered HTTP ${response.status}.`,
      "failed",
      { status: response.status },
    );
  }
  if (typeof body?.client_id !== "string" || !body.client_id)
    throw new McpAuthError("Dynamic client registration returned no client_id.", "failed");
  return body.client_id;
}

/** The first URL that answers 2xx JSON. A request the network or CORS blocks moves on to the next. */
async function firstJson(urls: string[], options: RequestOptions) {
  let blocked = false;
  for (const url of urls) {
    let sent: Awaited<ReturnType<typeof send>>;
    try {
      sent = await send(url, options, { headers: { accept: "application/json" } });
    } catch (error) {
      if (!(error instanceof McpAuthError) || error.code !== "network") throw error;
      blocked = true;
      continue;
    }
    const { response, signal } = sent;
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      continue;
    }
    const json = await readJson(url, response, signal, options);
    if (json && typeof json === "object") return { url, json };
  }
  if (blocked)
    throw new McpAuthError(
      "The OAuth metadata couldn't be read; the network or the browser's CORS rules blocked it.",
      "network",
    );
}

/** Sends one request under its own `timeout`, returning the signal its body must be read under. */
async function send(
  url: string,
  options: RequestOptions,
  init: RequestInit,
): Promise<{ response: Response; signal: AbortSignal }> {
  // Workers throw "Illegal invocation" when `fetch` is called detached from the global.
  const fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const signal = AbortSignal.any([
    AbortSignal.timeout(options.timeout ?? 10_000),
    ...(options.signal ? [options.signal] : []),
  ]);
  try {
    return { response: await abortable(fetch(url, { ...init, signal }), signal), signal };
  } catch (error) {
    throw requestFailure(url, error, signal, options);
  }
}

/** The body as JSON, or undefined when it isn't JSON. Fails past `MAX_BODY_BYTES` or the request's timeout. */
async function readJson(
  url: string,
  response: Response,
  signal: AbortSignal,
  options: RequestOptions,
): Promise<unknown> {
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let bytes = 0;
  try {
    for (;;) {
      const { done, value } = await abortable(reader.read(), signal);
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BODY_BYTES)
        throw new McpAuthError(
          `The answer from ${new URL(url).origin} passed ${MAX_BODY_BYTES / 1024} KiB.`,
          "failed",
          { status: response.status },
        );
      text += decoder.decode(value, { stream: true });
    }
  } catch (error) {
    if (error instanceof McpAuthError) throw error;
    throw requestFailure(url, error, signal, options, response.status);
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  try {
    return JSON.parse(text + decoder.decode());
  } catch {
    return undefined;
  }
}

/** Settles with `promise`, or rejects with the signal's reason once it aborts, whether or not `fetch` honours it. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

/** The caller's own abort as is; a timeout, a blocked request or an unreadable body as an McpAuthError. */
function requestFailure(
  url: string,
  error: unknown,
  signal: AbortSignal,
  options: RequestOptions,
  status?: number,
): unknown {
  if (options.signal?.aborted) return options.signal.reason;
  const origin = new URL(url).origin;
  const details = status === undefined ? {} : { status };
  if (signal.aborted)
    return new McpAuthError(
      `The request to ${origin} got no complete answer within ${options.timeout ?? 10_000} ms.`,
      "timeout",
      details,
    );
  if (error instanceof TypeError)
    return new McpAuthError(
      status === undefined
        ? `The request to ${origin} couldn't be sent; the network or the browser's CORS rules blocked it.`
        : `The answer from ${origin} couldn't be read.`,
      "network",
      details,
    );
  return error;
}

function oauthFailure(
  error: string,
  description: unknown,
  secrets: string[],
  status?: number,
): McpAuthError {
  const code = error.replace(/[^\w.-]/g, "").slice(0, 64);
  const text =
    typeof description === "string" &&
    !secrets.some((secret) => secret && description.includes(secret))
      ? description.slice(0, 500)
      : undefined;
  const denied = code === "access_denied";
  return new McpAuthError(
    denied
      ? "The sign-in was declined at the authorization server."
      : `The authorization server refused the sign-in (${code}).`,
    denied ? "denied" : "failed",
    { status, oauthError: error, oauthErrorDescription: text },
  );
}

/** `/.well-known/<name>` inserted before the URL's path, as RFC 8414 and RFC 9728 place it. */
function wellKnown(url: URL, name: string): string {
  const path = url.pathname === "/" ? "" : url.pathname.replace(/\/$/, "");
  return `${url.origin}/.well-known/${name}${path}`;
}

/** The order the MCP 2025-11-25 authorization spec lists for an issuer with and without a path. */
function authorizationServerMetadataUrls(issuer: URL): string[] {
  const path = issuer.pathname === "/" ? "" : issuer.pathname.replace(/\/$/, "");
  if (!path)
    return [
      `${issuer.origin}/.well-known/oauth-authorization-server`,
      `${issuer.origin}/.well-known/openid-configuration`,
    ];
  return [
    wellKnown(issuer, "oauth-authorization-server"),
    wellKnown(issuer, "openid-configuration"),
    `${issuer.origin}${path}/.well-known/openid-configuration`,
  ];
}

/** Same origin, and the endpoint's path is the resource's path or below it. */
function resourceMatches(endpoint: URL, resource: string): boolean {
  const url = URL.parse(resource);
  if (!url || url.origin !== endpoint.origin) return false;
  const base = trimSlash(url.pathname);
  const path = trimSlash(endpoint.pathname);
  return path === base || path.startsWith(`${base}/`);
}

function trimSlash(value: string): string {
  return value.replace(/\/$/, "");
}

/** https, or http on a loopback host when `loopback` allows it. */
function secureUrl(value: string, loopback: boolean): URL | undefined {
  const url = URL.parse(value);
  if (url?.protocol === "https:") return url;
  if (loopback && url?.protocol === "http:" && isLoopback(url)) return url;
}

function isLoopback(url: URL): boolean {
  return ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
}

function randomString(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

function base64url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
