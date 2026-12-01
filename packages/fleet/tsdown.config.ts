import { definePackage } from "../../tsdown.shared.ts";
import { fileURLToPath } from "node:url";
import { skillsAgentTable } from "./scripts/agent-table.ts";
import { barrelImports } from "./scripts/barrel-imports.ts";
import { skillsFetchBinding } from "./scripts/skills-fetch.ts";

// Every dependency is bundled, so dist/cli.mjs runs on its own: self-install copies dist/ into the
// state folder, away from node_modules, for the timer and the hooks to run.
export default definePackage({
  entry: {
    index: "src/index.ts",
    cli: "src/entry.ts",
    io: "src/io/index.ts",
    definitions: "src/definitions/index.ts",
    hosts: "src/hosts/index.ts",
    sync: "src/sync/index.ts",
  },
  platform: "node",
  plugins: [
    skillsFetchBinding(),
    barrelImports(
      ["io", "definitions", "hosts", "sync"].map((core) =>
        fileURLToPath(new URL(`src/${core}/index.ts`, import.meta.url)),
      ),
    ),
  ],
  // A CLI module imports the core (io, definitions, hosts, sync) through its barrels. Their modules
  // run nothing when loaded (io's fs.ts's exit counter aside, and fs.ts is always loaded), so one that
  // is not used stays out of the importer's chunks: the session hook does not load tar and git for
  // a barrel import.
  treeshake: {
    moduleSideEffects: [
      { test: /[\\/]src[\\/]io[\\/](?!fs\.ts$)[^\\/]+\.ts$/, sideEffects: false },
      { test: /[\\/]src[\\/](?:definitions|hosts|sync)[\\/][^\\/]+\.ts$/, sideEffects: false },
    ],
  },
  // The session hook and `list --json` use two small engine modules (plan.ts's kinds, through
  // kinds.ts, and skill-record.ts). The sync entry shares them, so on their own they would be two
  // more chunks for the hook to load; they go in fs.ts's chunk, which both already load.
  outputOptions: {
    codeSplitting: {
      groups: [
        {
          name: "fs",
          test: /[\\/]src[\\/](?:io[\\/]fs|sync[\\/]plan|sync[\\/]skill-record)\.ts$/,
          includeDependenciesRecursively: false,
        },
      ],
    },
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
