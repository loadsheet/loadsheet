#!/usr/bin/env node
// `loadsheet fleet ...` moved to fleetrc and only says so; `loadsheet mcp ...` checks an MCP server;
// anything else is loadsheet's.
const argv = process.argv.slice(2);
const [first, ...rest] = argv;
// After `--` a word is a pack, whatever it looks like.
const options = argv.includes("--") ? argv.slice(0, argv.indexOf("--")) : argv;

if (first === "fleet") {
  // The same words, quoted for a POSIX shell where they need it.
  const words = rest.map((word) =>
    /^[\w@%+=:,./-]+$/u.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`,
  );
  process.stderr.write(
    `loadsheet fleet moved to fleetrc: run \`${["npx fleetrc", ...words].join(" ")}\`\n`,
  );
  process.exitCode = 2;
} else if (first === "mcp") await import("./mcp.ts").then(({ run }) => run(rest));
else if (first === "build" || first === "wrapped" || options.includes("--ui"))
  await import("./ui.ts").then(({ run }) => run(argv));
else await import("./main.ts");
