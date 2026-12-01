import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** Give the remote shell a different hostname for fleet's self check, without changing its Scan. */
export function remoteShellPath(dir: string, host: string): string {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "uname"), `#!/bin/sh\nprintf '%s\\n' '${host}'\n`, { mode: 0o755 });
  return `${dir}:${process.env.PATH ?? ""}`;
}
