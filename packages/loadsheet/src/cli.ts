#!/usr/bin/env node
// `loadsheet fleet ...` moved to fleetrc and only says so; `loadsheet mcp ...` checks an MCP server;
// `loadsheet usage query ...` answers a question from the scan cache and `loadsheet usage audit`
// every one; anything else is loadsheet's.
const argv = process.argv.slice(2);
const [first, ...rest] = argv;
// After `--` a word is a pack, whatever it looks like.
const options = argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv;

if (first === "fleet") {
  process.stderr.write(
    "loadsheet fleet moved to fleetrc: replace `loadsheet fleet` with `npx fleetrc` and keep your original arguments as typed.\n",
  );
  process.exitCode = 2;
} else if (first === "mcp") await import("./mcp.ts").then(({ run }) => run(rest));
else if (first === "usage" && rest[0] === "query")
  await import("./query.ts").then(({ run }) => run(rest.slice(1)));
else if (first === "usage" && rest[0] === "audit")
  await import("./query.ts").then(({ run }) => run(rest.slice(1), { audit: true }));
else if (first === "build" || first === "wrapped" || options.includes("--ui"))
  await import("./ui.ts").then(({ run }) => run(argv));
else await import("./main.ts");
