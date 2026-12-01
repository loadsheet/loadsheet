import { definePackage } from "../../tsdown.shared.ts";
import { fileURLToPath } from "node:url";
import { skillsAgentTable } from "./scripts/agent-table.ts";
import { barrelImports } from "./scripts/barrel-imports.ts";

// Every dependency is bundled, so dist/cli.mjs runs on its own: self-install copies dist/ into the
// state folder, away from node_modules, for the timer and the hooks to run.
export default definePackage({
  entry: {
    index: "src/index.ts",
    cli: "src/entry.ts",
    io: "src/io/index.ts",
    definitions: "src/definitions/index.ts",
    hosts: "src/hosts/index.ts",
  },
  platform: "node",
  plugins: [
    barrelImports(
      ["io", "definitions", "hosts"].map((core) =>
        fileURLToPath(new URL(`src/${core}/index.ts`, import.meta.url)),
      ),
    ),
  ],
  // A CLI module imports the core (io, definitions, hosts) through its barrels. Their modules run
  // nothing when loaded (io's fs.ts's exit counter aside, and fs.ts is always loaded), so one that
  // is not used stays out of the importer's chunks: the session hook does not load tar and git for
  // a barrel import.
  treeshake: {
    moduleSideEffects: [
      { test: /[\\/]src[\\/]io[\\/](?!fs\.ts$)[^\\/]+\.ts$/, sideEffects: false },
      { test: /[\\/]src[\\/](?:definitions|hosts)[\\/][^\\/]+\.ts$/, sideEffects: false },
    ],
  },
  define: skillsAgentTable(),
  deps: {
    alwaysBundle: ["skills", "@vite-hub/schedule", "@loadsheet/harnesses/locations"],
    onlyBundle: [
      "skills",
      "@loadsheet/harnesses/locations",
      "yaml",
      "nostics",
      "tar",
      "@vite-hub/schedule",
      "@vite-hub/runtime",
      "cron-schedule",
      "jsonc-parser",
      "smol-toml",
      "fastest-levenshtein",
    ],
  },
});
