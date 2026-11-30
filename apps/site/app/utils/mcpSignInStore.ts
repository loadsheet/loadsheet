import type { McpPendingAuthorization } from "@loadsheet/mcp";

/**
  The pending sign-in in sessionStorage, kept apart from `mcpSignIn.ts` so the page can take it back the moment the
  authorization server returns, before that module's chunk has loaded.
*/

/** The one sessionStorage key a pending sign-in lives under. */
export const SIGN_IN_KEY = "loadsheet:mcp-sign-in";
/** How long a pending sign-in stays valid. */
export const SIGN_IN_MAX_AGE_MS = 10 * 60_000;

export type SignInStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** What the tab keeps while it is away at the authorization server. */
export interface StoredSignIn {
  pending: McpPendingAuthorization;
  url: string;
  /** The command the page offers when the sign-in can't finish here. */
  command: string;
  tokenCommand?: string;
  expires: number;
}

/**
  Reads and deletes the pending sign-in the callback's `state` belongs to, so a reload or a second tab can't use it
  again. A callback with another state isn't this tab's: it gets nothing, and a pending sign-in that is still valid
  stays for its own callback.
*/
export function takeSignIn(storage: SignInStorage, state: string | null): StoredSignIn | undefined {
  const stored = parse(storage.getItem(SIGN_IN_KEY));
  if (stored && state !== null && stored.pending.state === state) {
    storage.removeItem(SIGN_IN_KEY);
    return stored;
  }
  if (!stored || Date.now() > stored.expires) storage.removeItem(SIGN_IN_KEY);
  return undefined;
}

function parse(text: string | null): StoredSignIn | undefined {
  if (!text) return undefined;
  let stored: Partial<StoredSignIn>;
  try {
    stored = JSON.parse(text);
  } catch {
    return undefined;
  }
  return typeof stored.pending?.state === "string" &&
    typeof stored.url === "string" &&
    typeof stored.command === "string" &&
    typeof stored.expires === "number"
    ? (stored as StoredSignIn)
    : undefined;
}
