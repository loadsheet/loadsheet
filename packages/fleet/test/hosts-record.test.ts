import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { type Places, recordedHosts, recordHosts } from "../src/hosts/index.ts";
import { locateManifest, recordConfiguredFleet, writeConfig } from "../src/manifest.ts";
import { places as fleetrcPlaces } from "../src/paths.ts";

const made: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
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
    expect(JSON.parse(readFileSync(join(at.state, "hosts.json"), "utf8"))).toEqual({
      version: 1,
      hosts: ["vps", "maxi@100.105.98.81", "tag:servers"],
    });
    expect(recordedHosts(at)).toEqual(["vps", "maxi@100.105.98.81", "tag:servers"]);
    // An empty fleet is a fleet: no host to run on, which is not the same as no record.
    recordHosts(at, []);
    expect(recordedHosts(at)).toEqual([]);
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

it.skipIf(process.platform === "win32")(
  "records only the manifest reached by following symlinks before parent segments",
  async () => {
    const at = places();
    vi.stubEnv("XDG_CONFIG_HOME", at.config);
    vi.stubEnv("XDG_STATE_HOME", at.state);
    const configured = join(at.config, "manifest.json");
    const alternate = join(at.config, "nested", "manifest.json");
    const target = join(at.config, "nested", "sub");
    const alias = join(at.config, "alias");
    mkdirSync(target, { recursive: true });
    symlinkSync(target, alias);
    writeFileSync(configured, "{}");
    writeFileSync(alternate, "{}");
    writeConfig({ manifest: configured });
    recordHosts(fleetrcPlaces(), ["box"]);

    const throughAlias = `${alias}/../manifest.json`;
    const file = await locateManifest(throughAlias);
    await recordConfiguredFleet(throughAlias, file, ["other"]);
    expect(recordedHosts(fleetrcPlaces())).toEqual(["box"]);

    writeConfig({ manifest: throughAlias });
    await recordConfiguredFleet(alternate, await locateManifest(alternate), ["other", "extra"]);
    expect(recordedHosts(fleetrcPlaces())).toEqual(["other", "extra"]);
  },
);
