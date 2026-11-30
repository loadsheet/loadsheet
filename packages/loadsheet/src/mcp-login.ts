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

/** The fixed callback port; `LOADSHEET_OAUTH_PORT` moves it so tests don't need 33418 free. */
function fixedPort(): number {
  const port = Number(process.env.LOADSHEET_OAUTH_PORT);
  return Number.isInteger(port) && port > 0 && port < 65536 ? port : LOGIN_PORT;
}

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
      (callback.port === fixedPort() || !discovery.authorizationServer.registration_endpoint);
    const { url: authorizeUrl, pending } = await beginMcpAuthorization(discovery, {
      redirectUri,
      clientName: "loadsheet",
      ...(cimd ? { clientMetadataUrl: metadataUrl } : {}),
    });
    process.stderr.write(`Sign in to ${host} in your browser: ${authorizeUrl}\n`);
    if (process.stderr.isTTY && process.env.BROWSER !== "none") openBrowser(authorizeUrl);

    const { params, respond } = await callback.next(pending.state, TIMEOUT_MS);
    try {
      // Bounded by oauth.ts's per-request timeout, and the read after it by fetchMcpToolList's.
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
  /** Answers every browser request for this sign-in with a plain page. */
  respond: (text: string) => void;
}

async function listenForCallback() {
  let resolveNext: (callback: Callback) => void;
  const arrived = new Promise<Callback>((resolve) => (resolveNext = resolve));
  let taken = false;
  let expectedState: string | undefined;
  let respond!: (text: string) => void;
  const outcome = new Promise<string>((resolve) => (respond = resolve));
  // Some consent pages load the callback twice (a fetch, then a navigation): every request for this
  // sign-in gets the same page, and the server closes once the last one is answered.
  let answering = 0;
  const answer = (res: ServerResponse) => {
    answering++;
    // "close" fires whether the page went out or the browser dropped the request (a fetch the
    // navigation cancelled), so a dropped request never keeps the server open.
    res.once("close", () => {
      if (--answering === 0 && closing) shut();
    });
    void outcome.then((text) => {
      if (res.destroyed) return;
      res
        .writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "cache-control": "no-store",
          connection: "close",
        })
        .end(page(text));
    });
  };
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method !== "GET" || url.pathname !== "/callback") {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Not found\n");
      return;
    }
    // Only this sign-in's callback ends the wait; anything else, error or not, is turned away.
    if (expectedState === undefined || url.searchParams.get("state") !== expectedState) {
      res
        .writeHead(400, { "content-type": "text/plain; charset=utf-8" })
        .end("This callback doesn't belong to the sign-in in progress.\n");
      return;
    }
    answer(res);
    if (taken) return;
    taken = true;
    resolveNext({ params: url.searchParams, respond });
  });
  let closing = false;
  const shut = () => {
    server.close();
    server.closeAllConnections();
  };
  // Pages still being answered finish first, so the browser never sees a cut connection.
  const close = () => {
    closing = true;
    if (answering === 0) shut();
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
    await listen(fixedPort());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE") throw error;
    await listen(0);
  }
  return {
    port: (server.address() as AddressInfo).port,
    close,
    next: async (state: string, timeoutMs: number): Promise<Callback> => {
      expectedState = state;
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

/**
 * The program and arguments that open `url` in the default browser, run without a shell:
 * `cmd /c start` would expand %NAME% inside a URL the server's metadata chose.
 */
export function browserOpener(url: string, platform = process.platform): [string, string[]] {
  if (platform === "darwin") return ["open", [url]];
  if (platform === "win32") return ["rundll32", ["url.dll,FileProtocolHandler", url]];
  return ["xdg-open", [url]];
}

function openBrowser(url: string): void {
  const [command, args] = browserOpener(url);
  // A missing opener is fine: the URL is already on stderr.
  const child = spawn(command, args, { detached: true, stdio: "ignore", shell: false });
  child.on("error", () => {});
  child.unref();
}
