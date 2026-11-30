// Points fleetrc's @loadsheet/* dependencies at the tarballs packed here, for CI's fleetrc
// downstream job. Adds a pnpm override for every @loadsheet/* tarball to fleetrc's
// pnpm-workspace.yaml, and writes `skip=true` to $GITHUB_OUTPUT when fleetrc depends on no
// @loadsheet/* package yet.
//
//   node scripts/fleetrc-overrides.ts <fleetrc folder> <tarball folder>
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

const [fleetrc, tarballs] = process.argv.slice(2).map((path) => resolve(path));
if (!fleetrc || !tarballs) throw new Error("usage: fleetrc-overrides.ts <fleetrc> <tarballs>");

const output = (line: string) => {
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
};

const manifest = JSON.parse(readFileSync(join(fleetrc, "package.json"), "utf8")) as Record<
  string,
  Record<string, string> | undefined
>;
const fields = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
const asked = fields.flatMap((field) =>
  Object.keys(manifest[field] ?? {}).filter((name) => name.startsWith("@loadsheet/")),
);
if (asked.length === 0) {
  console.log("fleetrc has no @loadsheet/* dependency yet, so there is nothing to test against.");
  output("skip=true");
  process.exit(0);
}

const overrides = readdirSync(tarballs)
  .filter((file) => file.endsWith(".tgz"))
  .map((file) => {
    const path = join(tarballs, file);
    const text = execFileSync("tar", ["-xOzf", path, "package/package.json"], { encoding: "utf8" });
    return { name: (JSON.parse(text) as { name: string }).name, path };
  })
  .filter(({ name }) => name.startsWith("@loadsheet/"));
for (const name of asked)
  if (!overrides.some((override) => override.name === name))
    throw new Error(`fleetrc depends on ${name}, which no tarball here holds`);

// pnpm reads overrides from pnpm-workspace.yaml. Each goes under its `overrides:` key, which is
// added when the file has none.
const workspace = join(fleetrc, "pnpm-workspace.yaml");
const text = existsSync(workspace) ? readFileSync(workspace, "utf8") : "";
const lines = overrides.map(
  ({ name, path }) => `  ${JSON.stringify(name)}: ${JSON.stringify(`file:${path}`)}`,
);
const key = /^overrides:[ \t]*$/mu;
writeFileSync(
  workspace,
  key.test(text)
    ? text.replace(key, (found) => [found, ...lines].join("\n"))
    : `${text.replace(/\n?$/u, "\n")}overrides:\n${lines.join("\n")}\n`,
);
console.log(
  `fleetrc depends on ${asked.join(", ")}; every @loadsheet/* now resolves to its tarball:`,
);
for (const { name, path } of overrides) console.log(`  ${name} -> ${path}`);
output("skip=false");
