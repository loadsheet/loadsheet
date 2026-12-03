import { cpSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { definePackage } from "../../tsdown.shared.ts";

const from = fileURLToPath(new URL("../../apps/page/dist/", import.meta.url));
const to = fileURLToPath(new URL("dist/web/", import.meta.url));

// The CLI ships no types: nothing imports it.
export default definePackage({
  entry: { cli: "src/cli.ts", "scan-worker": "src/scan-worker.ts" },
  platform: "node",
  dts: false,
  hooks: {
    // The web UI's build, when there is one, goes into dist/web, where `loadsheet build` and
    // `loadsheet --ui` read it. Without apps/page/dist this build of loadsheet has no web UI.
    "build:done"() {
      if (!existsSync(`${from}index.html`)) return;
      cpSync(from, to, { recursive: true, filter: (path) => !path.startsWith(`${from}schema`) });
      console.log("Copied apps/page/dist to dist/web");
    },
  },
});
