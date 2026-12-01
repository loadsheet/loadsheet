// Finding the tailscale CLI and reading its status, through fake CLIs in a temporary folder.
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";
import { tailscaleFallbacks, tailscaleStatus } from "../src/hosts/index.ts";
import { places, scratch } from "./places.ts";

describe("finding the tailscale CLI", () => {
  it.skipIf(process.platform === "win32")(
    "finds usable installers off PATH and runs the Mac app in CLI mode",
    async () => {
      const dir = scratch();
      const cli = join(dir, "tailscale");
      const app = join(dir, "Tailscale.app", "Contents", "MacOS", "Tailscale");
      const broken = join(dir, "broken");
      const stopped = join(dir, "stopped");
      const missing = join(dir, "missing");
      const status = { BackendState: "Running", Self: {} };
      const printStatus = `echo '${JSON.stringify(status)}'\n`;
      try {
        mkdirSync(dirname(app), { recursive: true });
        writeFileSync(
          app,
          `#!/bin/sh\n[ "$TAILSCALE_BE_CLI:$FLEETRC_TEST_APP" = 1:yes ] || exit 1\n${printStatus}`,
          { mode: 0o755 },
        );
        writeFileSync(cli, `#!/bin/sh\n[ "$TAILSCALE_BE_CLI" = 0 ] || exit 1\n${printStatus}`, {
          mode: 0o755,
        });
        writeFileSync(broken, `#!${missing}\n`, { mode: 0o755 });
        writeFileSync(stopped, "#!/bin/sh\necho 'not connected' >&2\nexit 1\n", { mode: 0o755 });
        vi.stubEnv("PATH", join(dir, "empty"));
        vi.stubEnv("FLEETRC_TAILSCALE", undefined);
        vi.stubEnv("FLEETRC_TEST_APP", "yes");
        vi.stubEnv("TAILSCALE_BE_CLI", "0");
        expect(await tailscaleStatus(places(), [], 5_000, [missing, broken, cli])).toEqual({
          status,
        });
        expect(await tailscaleStatus(places(), [], 5_000, [app])).toEqual({ status });
        expect(await tailscaleStatus(places(), [], 5_000, [stopped, cli])).toEqual({
          error: "`tailscale status` failed: not connected",
        });
        expect(await tailscaleStatus(places(), [], 5_000, [missing, broken])).toEqual({
          error: "tailscale is not installed, or not on PATH",
        });
        vi.stubEnv("FLEETRC_TAILSCALE", "tailscale");
        expect(await tailscaleStatus(places(), [], 5_000, [cli])).toEqual({
          error: "tailscale is not installed, or not on PATH",
        });
      } finally {
        vi.unstubAllEnvs();
      }
    },
  );

  it("looks where the Mac app and Homebrew install it, and in Program Files", () => {
    expect(tailscaleFallbacks("darwin")).toContain(
      "/Applications/Tailscale.app/Contents/MacOS/Tailscale",
    );
    expect(tailscaleFallbacks("darwin")).toContain("/opt/homebrew/bin/tailscale");
    expect(tailscaleFallbacks("win32", { ProgramFiles: "D:\\Apps" })).toEqual([
      join("D:\\Apps", "Tailscale", "tailscale.exe"),
    ]);
    expect(tailscaleFallbacks("linux")).toEqual([]);
  });
});
