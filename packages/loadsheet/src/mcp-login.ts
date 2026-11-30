// `loadsheet mcp <url> --login`: an OAuth sign-in in the user's browser with a callback on
// 127.0.0.1. The access token lives in this process for one read: never printed, never on disk.
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  beginMcpAuthorization,
  discoverMcpAuthorization,
  finishMcpAuthorization,
  McpFetchError,
  parseWwwAuthenticate,
  type McpToolList,
} from "@loadsheet/mcp";

/** The fixed port cli-client.json lists, so a client metadata URL works without loopback port variance. */
export const LOGIN_PORT = 33418;
const CLIENT_METADATA_URL = "https://loadsheet.dev/oauth/cli-client.json";
const TIMEOUT_MS = 5 * 60_000;

/** A sign-in that stopped short. Its message is for stderr and never holds a token. */
export class McpLoginError extends Error {
  override name = "McpLoginError";
}

/** A 401, or a 403 with a Bearer challenge, is a server asking for a sign-in. */
export function wantsSignIn(error: McpFetchError): boolean {
  if (error.status === 401) return true;
  return (
    error.status === 403 &&
    error.wwwAuthenticate !== undefined &&
    parseWwwAuthenticate(error.wwwAuthenticate) !== undefined
  );
}

/**
 * Reads the server without a token first and signs in only when it asks for one. `read` sends
 * the extra headers along with the user's own.
 */
export async function readWithLogin(
  url: string,
  read: (headers?: Record<string, string>) => Promise<McpToolList>,
): Promise<McpToolList> {
  let refused: McpFetchError;
  try {
    return await read();
  } catch (error) {
    if (!(error instanceof McpFetchError) || !wantsSignIn(error)) throw error;
    refused = error;
  }
  const host = new URL(url).host;
  const accessToken = await signIn(url, host, refused.wwwAuthenticate);
  try {
    return await read({ authorization: `Bearer ${accessToken}` });
  } catch (error) {
    if (!(error instanceof McpFetchError)) throw error;
    throw new McpLoginError(
      `Signed in to ${host}, but the server still can't be read: ${error.message}`,
    );
  }
}

async function signIn(
  url: string,
  host: string,
  wwwAuthenticate: string | undefined,
): Promise<string> {
  const discovery = await discoverMcpAuthorization(url, wwwAuthenticate ? { wwwAuthenticate } : {});
  const metadataUrl = process.env.LOADSHEET_OAUTH_CLIENT_METADATA ?? CLIENT_METADATA_URL;
  const callback = await listenForCallback();
  try {
    const redirectUri = `http://127.0.0.1:${callback.port}/callback`;
    // cli-client.json lists the fixed port and the portless loopback URI. Off the fixed port,
    // dynamic registration names the exact URI, so it goes first; CIMD relies on port variance.
    const cimd =
      metadataUrl !== "" &&
      (callback.port === LOGIN_PORT || !discovery.authorizationServer.registration_endpoint);
    const { url: authorizeUrl, pending } = await beginMcpAuthorization(discovery, {
      redirectUri,
      clientName: "loadsheet",
      ...(cimd ? { clientMetadataUrl: metadataUrl } : {}),
    });
    process.stderr.write(`Sign in to ${host} in your browser: ${authorizeUrl}\n`);
    if (process.stderr.isTTY && process.env.BROWSER !== "none") openBrowser(authorizeUrl);

    const { params, respond } = await callback.next(TIMEOUT_MS);
    try {
      const token = await finishMcpAuthorization(pending, params);
      respond("Signed in. You can close this tab and go back to the terminal.");
      return token.accessToken;
    } catch (error) {
      respond(`Sign-in failed: ${(error as Error).message}`);
      throw error;
    }
  } finally {
    callback.close();
  }
}

interface Callback {
  params: URLSearchParams;
  /** Answers the browser with a plain page and closes the server. */
  respond: (text: string) => void;
}

async function listenForCallback() {
  let resolveNext: (callback: Callback) => void;
  const arrived = new Promise<Callback>((resolve) => (resolveNext = resolve));
  let taken = false;
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (taken || req.method !== "GET" || url.pathname !== "/callback") {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found\n");
      return;
    }
    taken = true;
    resolveNext({
      params: url.searchParams,
      respond: (text) => {
        res
          .writeHead(200, {
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-store",
            connection: "close",
          })
          .end(page(text), () => close());
      },
    });
  });
  const close = () => {
    server.close();
    server.closeAllConnections();
  };
  const listen = (port: number) =>
    new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen(port, "127.0.0.1", () => {
        server.off("error", reject);
        resolve();
      });
    });
  try {
    await listen(LOGIN_PORT);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    await listen(0);
  }
  return {
    port: (server.address() as AddressInfo).port,
    close,
    next: async (timeoutMs: number): Promise<Callback> => {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(
              new McpLoginError(
                `No sign-in came back within ${timeoutMs / 60_000} minutes; run the command again to retry.`,
              ),
            ),
          timeoutMs,
        );
      });
      try {
        return await Promise.race([arrived, timeout]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

function page(text: string): string {
  const escaped = text.replace(/[&<>"']/gu, (char) => `&#${char.charCodeAt(0)};`);
  return `<!doctype html><meta charset="utf-8"><title>loadsheet</title><p>${escaped}</p>\n`;
}

function openBrowser(url: string): void {
  const [command, args, verbatim] =
    process.platform === "darwin"
      ? ["open", [url], false]
      : process.platform === "win32"
        ? ["cmd", [`/c start "" "${url}"`], true]
        : ["xdg-open", [url], false];
  // A missing opener is fine: the URL is already on stderr.
  const child = spawn(command, args, {
    detached: true,
    stdio: "ignore",
    windowsVerbatimArguments: verbatim,
  });
  child.on("error", () => {});
  child.unref();
}
