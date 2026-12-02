import { builtinModules } from "node:module";
import { defineConfig } from "vite-plus";

// schema and core run in the browser too, so they import no Node builtin and none of the Node-side packages.
const message = "schema and core are isomorphic: no Node builtins, kit, harnesses or loadsheet.";
const isomorphicImports = {
  paths: [...builtinModules, "@loadsheet/kit", "@loadsheet/harnesses", "loadsheet"].map((name) => ({
    name,
    message,
  })),
  patterns: [
    { group: ["node:*", "@loadsheet/kit/*", "@loadsheet/harnesses/*", "loadsheet/*"], message },
    // A relative path into a sibling package gets past the names above.
    { regex: "\\.\\./(.*/)?(kit|harnesses|loadsheet)(/|$)", message },
  ],
};

// harnesses and kit's main entry run in the browser too; kit's Node readers live in `@loadsheet/kit/node`.
const nodeMessage =
  "harnesses and kit's main entry are isomorphic: no Node builtins or @loadsheet/kit/node.";
const nodeFreeImports = {
  paths: [...builtinModules, "@loadsheet/kit/node"].map((name) => ({ name, message: nodeMessage })),
  patterns: [
    { group: ["node:*"], message: nodeMessage },
    // A relative path into kit's node folder gets past the names above.
    { regex: "^\\.\\.?/(.*/)?node(/|$)", message: nodeMessage },
  ],
};

// The report UI renders in the browser and, inside apps/site, on Nuxt's server: no Node builtins, none of the
// Node-side packages, and nothing from Nuxt, so the shell that mounts it stays free to be Vite or Nuxt.
const uiMessage =
  "@loadsheet/ui runs in the browser and in Nuxt SSR: no Node builtins, kit, harnesses, loadsheet or Nuxt.";
const uiImports = {
  paths: [
    ...builtinModules,
    "@loadsheet/kit",
    "@loadsheet/harnesses",
    "loadsheet",
    "nuxt",
    "#imports",
    "#app",
  ].map((name) => ({ name, message: uiMessage })),
  patterns: [
    {
      group: [
        "node:*",
        "@loadsheet/kit/*",
        "@loadsheet/harnesses/*",
        "loadsheet/*",
        "nuxt/*",
        "#app/*",
      ],
      message: uiMessage,
    },
    { regex: "\\.\\./(.*/)?(kit|harnesses|loadsheet)(/|$)", message: uiMessage },
  ],
};

// What `nuxt build` and `wrangler dev` write in apps/site.
const nuxtOutput = [
  "apps/site/.nuxt/**",
  "apps/site/.output/**",
  "apps/site/.vitehub/**",
  "apps/site/.wrangler/**",
];

// resolve runs in a Cloudflare Worker too: no git, no child processes, and no CLI or fleet.
const workerMessage =
  "resolve runs in a Cloudflare Worker: no child processes, git, loadsheet or @loadsheet/fleet.";
const workerImports = {
  paths: ["child_process", "node:child_process", "simple-git", "loadsheet", "@loadsheet/fleet"].map(
    (name) => ({ name, message: workerMessage }),
  ),
  patterns: [{ group: ["loadsheet/*", "@loadsheet/fleet/*"], message: workerMessage }],
};

// mcp runs in a Cloudflare Worker and the browser, where code can't be compiled at runtime: no Node
// builtins, no other loadsheet package, and no eval. Its Ajv validators are compiled ahead of time.
const mcpMessage =
  "@loadsheet/mcp runs in Workers and the browser: no Node builtins, Ajv or other loadsheet packages.";
const mcpImports = {
  paths: [...builtinModules, "loadsheet", "ajv"].map((name) => ({ name, message: mcpMessage })),
  patterns: [{ group: ["node:*", "@loadsheet/*", "loadsheet/*", "ajv/*"], message: mcpMessage }],
};

// The loadsheet CLI runs on a fleet through fleet's hosts entry; the rest of fleet is fleetrc's.
const loadsheetMessage =
  "loadsheet imports @loadsheet/fleet/hosts, no other @loadsheet/fleet entry.";
const loadsheetImports = {
  paths: [{ name: "@loadsheet/fleet", message: loadsheetMessage }],
  patterns: [
    { group: ["@loadsheet/fleet/*", "!@loadsheet/fleet/hosts"], message: loadsheetMessage },
  ],
};

// A message's text goes to the local program that calls `readMessages`, and to nothing loadsheet
// runs or serves: the CLI, the scan and its cache, and the web never import the readers or the
// walk. A path with no `importNames` refuses every form of import, a namespace import included.
const messagesMessage =
  "A message's text never reaches a command, a Scan, a Report, the cache or the web: no @loadsheet/harnesses/messages and no @loadsheet/kit/messages here.";
const messagesImports = {
  paths: [
    { name: "@loadsheet/harnesses/messages", message: messagesMessage },
    { name: "@loadsheet/kit/messages", message: messagesMessage },
  ],
  patterns: [
    // A relative path to the readers, the walk or its types gets past the names above.
    {
      regex: "^\\.{1,2}/(.*/)?((claude-code|codex|pi|t3)-)?messages(\\.ts|\\.mjs)?$",
      message: messagesMessage,
    },
  ],
};
/** `base` with the messages guard added to it. */
const withMessagesGuard = (base: {
  paths: { name: string; message: string }[];
  patterns: object[];
}) => ({
  paths: [...base.paths, ...messagesImports.paths],
  patterns: [...base.patterns, ...messagesImports.patterns],
});

// Written by packages/mcp/scripts/generate.ts.
const generated = ["packages/mcp/src/generated/**"];

export default defineConfig({
  run: {
    tasks: {
      "packages:build": {
        // The web UI builds first: `loadsheet` copies its page into dist/web.
        command: 'pnpm -r --filter "./packages/*" --filter @loadsheet/page run build',
        cache: {
          input: [
            "packages/*/src/**",
            "packages/ui/src/**",
            "packages/schema/schema/**",
            "packages/*/package.json",
            "packages/*/tsdown.config.ts",
            "packages/loadsheet/scripts/copy-web.ts",
            "apps/page/src/**",
            "apps/page/index.html",
            "apps/page/package.json",
            "apps/page/vite.config.ts",
            "packages/*/README.md",
            "packages/*/LICENSE",
            "tsdown.shared.ts",
            "tsconfig.json",
            "package.json",
            "pnpm-lock.yaml",
            "pnpm-workspace.yaml",
            ".node-version",
            "vite.config.ts",
          ],
          output: ["packages/*/dist/**", "apps/page/dist/**"],
          env: ["NODE_ENV"],
        },
      },
    },
  },
  test: {
    projects: [
      {
        test: {
          name: "packages",
          include: ["packages/*/test/**/*.test.ts"],
          // fleet runs as its own project, with its own timeouts.
          exclude: ["**/node_modules/**", "packages/fleet/**", "packages/ui/**"],
        },
      },
      "packages/fleet",
      // The report UI, with Vue's plugin and its aliases to the workspace sources.
      "packages/ui",
      // The CLI page's own tests, with its aliases to the workspace sources.
      "apps/page",
      // loadsheet.dev's server code that runs without Nuxt; e2e.mjs checks a running site.
      { test: { name: "site", include: ["apps/site/test/**/*.test.ts"] } },
    ],
  },
  staged: {
    "*": "vp check --fix",
  },
  fmt: { ignorePatterns: ["**/dist/**", ...nuxtOutput, ...generated] },
  lint: {
    ignorePatterns: ["**/dist/**", ...nuxtOutput, ...generated],
    options: { typeAware: true, typeCheck: false },
    overrides: [
      {
        files: ["packages/core/src/**", "packages/schema/src/**"],
        rules: { "no-restricted-imports": ["error", isomorphicImports] },
      },
      {
        files: ["packages/harnesses/src/**", "packages/kit/src/**"],
        rules: { "no-restricted-imports": ["error", withMessagesGuard(nodeFreeImports)] },
      },
      {
        // Everything `@loadsheet/kit/node` exports, the scan, its cache and its workers among it.
        files: ["packages/kit/src/node/**"],
        rules: { "no-restricted-imports": ["error", messagesImports] },
      },
      {
        // The walk itself, the one file of kit's node folder that reads a message's text.
        files: ["packages/kit/src/node/messages.ts"],
        rules: { "no-restricted-imports": "off" },
      },
      {
        // The readers the walk is given and the lookup a caller joins to it, which no other file
        // of harnesses imports.
        files: [
          "packages/harnesses/src/messages.ts",
          "packages/harnesses/src/claude-code-messages.ts",
          "packages/harnesses/src/codex-messages.ts",
          "packages/harnesses/src/pi-messages.ts",
          "packages/harnesses/src/t3-messages.ts",
        ],
        rules: { "no-restricted-imports": ["error", nodeFreeImports] },
      },
      {
        files: ["packages/ui/src/**"],
        rules: { "no-restricted-imports": ["error", withMessagesGuard(uiImports)] },
      },
      {
        files: ["packages/resolve/src/**"],
        rules: { "no-restricted-imports": ["error", withMessagesGuard(workerImports)] },
      },
      {
        files: ["packages/loadsheet/src/**"],
        rules: { "no-restricted-imports": ["error", withMessagesGuard(loadsheetImports)] },
      },
      {
        files: ["apps/page/src/**", "apps/site/app/**", "apps/site/server/**"],
        rules: { "no-restricted-imports": ["error", messagesImports] },
      },
      {
        files: ["packages/mcp/src/**"],
        rules: {
          "no-restricted-imports": ["error", mcpImports],
          "no-eval": "error",
          "no-new-func": "error",
        },
      },
    ],
  },
});
