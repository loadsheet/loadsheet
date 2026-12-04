import { spawnSync } from "node:child_process";
import * as NodeFS from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { beforeEach, expect, it, onTestFinished } from "vite-plus/test";

const CLI = NodePath.join(import.meta.dirname, "../dist/cli.mjs");
const CONFIG = NodePath.join(import.meta.dirname, "../../harnesses/test/fixtures/messages");
let home: string;
let out: string;

beforeEach(async () => {
  home = await NodeFS.mkdtemp(NodePath.join(NodeOS.tmpdir(), "loadsheet-history-cli-"));
  const temp = home;
  onTestFinished(() => NodeFS.rm(temp, { recursive: true, force: true }));
  out = NodePath.join(home, "history.jsonl");
});

const run = () =>
  spawnSync(
    process.execPath,
    [
      "--import",
      "data:text/javascript,if(process.platform!=='win32')process.umask(0o022)",
      CLI,
      "--since",
      "2026-01-10",
      "--until",
      "2026-01-11",
      "--out",
      out,
    ],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        HOME: home,
        USERPROFILE: home,
        CLAUDE_CONFIG_DIR: CONFIG,
        CODEX_HOME: home,
        PI_CODING_AGENT_DIR: home,
      },
    },
  );

it.skipIf(process.platform === "win32")(
  "writes new export files with owner-only permissions",
  async () => {
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect((await NodeFS.stat(out)).mode & 0o777).toBe(0o600);
    expect(await NodeFS.readFile(out, "utf8")).toContain("CANARY-LS-prompt");
  },
);

it("refuses to overwrite a file", async () => {
  await NodeFS.writeFile(out, "keep this\n");
  const result = run();
  expect(result.status, result.stderr).toBe(1);
  expect(await NodeFS.readFile(out, "utf8")).toBe("keep this\n");
});
