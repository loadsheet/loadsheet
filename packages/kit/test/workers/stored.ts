import { defineHarness, type FolderStore, type Harness } from "../../src/index.ts";
import type { MachineStore } from "../../src/node/index.ts";

/** A store over `<home>/.fold/<id>/meta.json`, whose `day` it counts a session on. */
const folder = (name: string, root: string): FolderStore => ({
  kind: "folder",
  name,
  root: (at) => `${at.home}/${root}`,
  depth: 1,
  files: ["meta.json"],
  facts: ({ files }) => {
    const { day } = JSON.parse(files["meta.json"] ?? "{}") as { day: string };
    return [{ type: "usage-session", day, via: "cli", project: "~/code", thread: "main" }];
  },
});

export const storedHarness: Harness = defineHarness({
  id: "stored",
  signals: {
    listing: "none",
    modelUse: "none",
    userUse: "none",
    instructions: "none",
    mcp: "none",
    tokens: "none",
    usage: "exact",
    cacheTtl: "none",
    turns: "none",
    hours: "none",
    tools: "none",
    limits: "none",
  },
  inventory: async () => [],
  machine: {
    home: (at) => `${at.home}/.fold`,
    sources: () => [],
    inventory: async () => [],
    stores: () => [folder("fold-sessions", ".fold")],
  },
});

/** A store no harness owns, as `scanMachine`'s `stores` option names it. */
export const driverStore: MachineStore = {
  ...folder("driver-sessions", ".driver"),
  harness: "driver",
};
