import * as NodePath from "node:path";
import { claudeMessages } from "@loadsheet/harnesses/messages";
import { describe, expect, it } from "vite-plus/test";
import { readHistory } from "../src/index.ts";

// The invented Claude Code sessions the readers' tests use: no line comes from a real transcript.
const CONFIG = NodePath.join(import.meta.dirname, "../../harnesses/test/fixtures/messages");

const history = () =>
  readHistory({
    place: { home: "/home/user", env: { CLAUDE_CONFIG_DIR: CONFIG } },
    since: Date.parse("2026-01-10T00:00:00.000Z"),
    until: Date.parse("2026-01-11T00:00:00.000Z"),
    formats: [claudeMessages],
  });

describe("readHistory", () => {
  it("keeps what the user wrote and each session's last reply, oldest first", async () => {
    const rows = await history();
    // No subagent's brief or result, no notification, no other agent's message, no tool output,
    // and one reply per session: the last.
    expect(rows.map((row) => [row.kind, row.text])).toEqual([
      ["prompt", "CANARY-LS-prompt rename the helper in the sidebar"],
      ["prompt", ""], // An image with no text.
      ["prompt", "CANARY-LS-unknown a line no rule knows"],
      ["queued", "CANARY-LS-queued also update the changelog"],
      ["queued", "CANARY-LS-queued and match this screenshot"],
      ["command", "/deploy CANARY-LS-args staging --dry-run"],
      ["command", "/clear"],
      ["command", "!ls CANARY-LS-shell"],
      ["reply", "CANARY-LS-reply Done for now."],
      ["prompt", "CANARY-LS-prompt now check the footer links too"],
      ["reply", "CANARY-LS-reply The footer links are fine."],
      ["prompt", "CANARY-LS-prompt write the parser"],
      ["queued", "CANARY-LS-queued and update the changelog"],
      ["prompt", "CANARY-LS-prompt now run the build"],
      ["reply", "CANARY-LS-reply The build passes."],
    ]);
    expect(rows.map((row) => row.at)).toEqual(rows.map((row) => row.at).toSorted());
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    expect(rows[0]).toMatchObject({ harness: "claude-code", project: "~/site" });
  });
});
