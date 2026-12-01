import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import {
  configuredManifestHosts,
  type Places,
  recordedHosts,
  recordHosts,
} from "../src/hosts/index.ts";
import { cloneKey } from "../src/io/index.ts";

const made: string[] = [];
afterEach(() => {
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** Another program's places, in a fresh folder: `hosts.json` belongs to whoever passes them. */
function places(): Places {
  const root = mkdtempSync(join(tmpdir(), "hosts-record-"));
  made.push(root);
  return { program: "deskhosts", state: join(root, "state"), config: join(root, "config") };
}

describe("recorded hosts", () => {
  it("are undefined until a fleet is recorded, then the entries as given", () => {
    const at = places();
    expect(recordedHosts(at)).toBeUndefined();
    recordHosts(at, ["vps", "maxi@100.105.98.81", "tag:servers"]);
    expect(JSON.parse(readFileSync(join(at.state, "hosts.json"), "utf8"))).toMatchObject({
      version: 1,
      hosts: ["vps", "maxi@100.105.98.81", "tag:servers"],
    });
    expect(recordedHosts(at)).toEqual(["vps", "maxi@100.105.98.81", "tag:servers"]);
    // An empty fleet is a fleet: no host to run on, which is not the same as no record.
    recordHosts(at, []);
    expect(recordedHosts(at)).toEqual([]);
  });

  it("rejects a record written by another config profile sharing the state directory", () => {
    const at = places();
    recordHosts(at, ["work-box"]);
    expect(recordedHosts({ ...at, config: join(at.config, "personal") })).toBeUndefined();
    expect(recordedHosts(at)).toEqual(["work-box"]);
  });

  it("falls back to the configured cached revision without using an equivalent override's checkout", async () => {
    const at = places();
    const selected = "https://github.com/example/team";
    const path = "team.json";
    const cache = join(at.state, "cache", "manifests");
    mkdirSync(at.config, { recursive: true });
    writeFileSync(
      join(at.config, "config.json"),
      JSON.stringify({ manifest: `${selected}//${path}` }),
    );
    for (const [url, host] of [
      [selected, "current-box"],
      [`${selected}.git`, "earlier-box"],
    ] as const) {
      const checkout = join(cache, cloneKey(url));
      mkdirSync(checkout, { recursive: true });
      writeFileSync(`${checkout}.json`, JSON.stringify({ commit: "cached", collisions: [] }));
      writeFileSync(join(checkout, path), JSON.stringify({ fleet: [host] }));
    }
    expect(await configuredManifestHosts(at, ["default.json"])).toEqual(["current-box"]);
  });

  it("replace the file whole, leaving no temporary file", () => {
    const at = places();
    recordHosts(at, ["a", "b"]);
    recordHosts(at, ["c"]);
    expect(recordedHosts(at)).toEqual(["c"]);
    expect(readdirSync(at.state)).toEqual(["hosts.json"]);
  });

  it.each([
    ["not JSON", "{"],
    ["another version", JSON.stringify({ version: 2, hosts: ["vps"] })],
    ["no version", JSON.stringify({ hosts: ["vps"] })],
    ["hosts that are not a list", JSON.stringify({ version: 1, hosts: "vps" })],
    ["a host that is not a string", JSON.stringify({ version: 1, hosts: ["vps", 7] })],
    ["a list at the top", JSON.stringify(["vps"])],
  ])("are undefined for a file with %s", (_, text) => {
    const at = places();
    mkdirSync(at.state, { recursive: true });
    writeFileSync(join(at.state, "hosts.json"), text);
    expect(recordedHosts(at)).toBeUndefined();
  });

  it("are undefined when hosts.json cannot be read as a file", () => {
    const at = places();
    mkdirSync(join(at.state, "hosts.json"), { recursive: true });
    expect(recordedHosts(at)).toBeUndefined();
  });
});
