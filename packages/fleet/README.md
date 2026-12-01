# @loadsheet/fleet

The library under [fleetrc](https://github.com/words-with-agents/fleetrc). fleetrc is the CLI that keeps the same skills, hooks and MCP servers on every agent and every machine. This package is its core: it has no CLI and parses no arguments.

```sh
npm install @loadsheet/fleet
```

It has four entries.

## `Places`

Every function that reads or writes a program's own files takes a `Places`: the program's name and its folders. The library names no program. A caller passes its own.

```ts
import { standardPlaces } from "@loadsheet/fleet/io";

// { program: "mytool", state: "~/.local/state/mytool", config: "~/.config/mytool" }
const places = standardPlaces("mytool");
```

`program` also names the environment variables the library reads, such as `MYTOOL_SSH` for the ssh command.

## `@loadsheet/fleet/io`

Edit config files that agents and users also write. A JSON, JSONC or TOML file keeps its comments, key order and layout outside the edited key.

```ts
import { editConfigFile } from "@loadsheet/fleet/io";

editConfigFile(places, "/home/me/.claude/settings.json", () => [
  { path: ["env", "MY_FLAG"], value: "1" },
]);
```

It also holds git and npm fetches, locks, globs, tar archives and file hashes.

## `@loadsheet/fleet/definitions`

Read hook and MCP server definitions, and turn them into each agent's own format.

```ts
import { mcpEntries, parseMcpFile } from "@loadsheet/fleet/definitions";

const { servers, problems } = parseMcpFile(places, text);
const { entries } = mcpEntries("codex", servers);
```

## `@loadsheet/fleet/hosts`

Find hosts over Tailscale and ssh, and run a command on each.

```ts
import { recordedHosts, resolveHosts, runOnHosts } from "@loadsheet/fleet/hosts";

const hosts = recordedHosts(places) ?? [];
const runs = await runOnHosts(
  places,
  async (remoteCommand) => (await resolveHosts(places, hosts, { remoteCommand })).targets,
  ["uname", "-a"],
);
for (const run of runs) console.log(run.host, run.exitCode, run.stdout);
```

## `@loadsheet/fleet/sync`

The sync engine. It fetches skills from git, npm and local folders and links them into each agent's folder. The caller gives it a `SyncHost`, which loads the plan from the caller's own config.

```ts
import { sync } from "@loadsheet/fleet/sync";

const report = await sync(places, host, { dryRun: true });
```

The library writes only when its caller asks. Use fleetrc for a ready CLI: `npx fleetrc --help`.

When redistributing a standalone build that bundles `/sync`, include the package's
`dist/third-party` directory alongside the resulting bundle. It contains the licenses and
notices for the vendored code.

Part of [loadsheet](https://github.com/words-with-agents/loadsheet). MIT licensed.
