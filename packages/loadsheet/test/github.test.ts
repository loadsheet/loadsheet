import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { batchQuery, keptOf, readCache, refreshPulls, stale } from "../src/github.ts";

const NOW = new Date("2026-11-24T15:00:00.000Z");
const pull = (createdAt: string, authored: string[], extra: object = {}) => ({
  state: "MERGED",
  createdAt,
  mergedAt: "2026-11-24T12:00:00Z",
  closedAt: "2026-11-24T12:00:00Z",
  commits: {
    totalCount: authored.length,
    nodes: authored.map((authoredDate) => ({ commit: { authoredDate } })),
  },
  ...extra,
});

let tmp: string;
let path: string;
beforeEach(async () => {
  tmp = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "loadsheet-github-"));
  path = NodePath.join(tmp, "cache", "github-pulls.json");
});
afterEach(async () => {
  await NodeFSP.rm(tmp, { recursive: true, force: true });
});

describe("--github", () => {
  it("counts the commits written after a pull request opened", () => {
    const kept = keptOf(
      pull("2026-11-24T10:00:00Z", [
        "2026-11-24T09:00:00Z",
        "2026-11-24T09:59:59Z",
        "2026-11-24T10:30:00Z",
      ]),
      NOW.toISOString(),
    );
    expect(kept).toEqual({
      state: "merged",
      createdAt: "2026-11-24T10:00:00Z",
      mergedAt: "2026-11-24T12:00:00Z",
      closedAt: "2026-11-24T12:00:00Z",
      commits: 3,
      after: 1,
      checkedAt: NOW.toISOString(),
    });
    expect(keptOf(null, NOW.toISOString())).toBeUndefined();
  });

  it("asks again about open pull requests after an hour, and gone ones after a week", () => {
    const at = (ms: number) => new Date(NOW.getTime() - ms).toISOString();
    const open = { state: "open", createdAt: "x", commits: 0, after: 0 } as const;
    expect(stale(undefined, NOW.getTime())).toBe(true);
    expect(stale({ ...open, checkedAt: at(30 * 60_000) }, NOW.getTime())).toBe(false);
    expect(stale({ ...open, checkedAt: at(2 * 3_600_000) }, NOW.getTime())).toBe(true);
    expect(stale({ ...open, state: "merged", checkedAt: at(1e10) }, NOW.getTime())).toBe(false);
    expect(stale({ gone: true, checkedAt: at(86_400_000) }, NOW.getTime())).toBe(false);
    expect(stale({ gone: true, checkedAt: at(8 * 86_400_000) }, NOW.getTime())).toBe(true);
  });

  it("names only owner, repo and number in its query", () => {
    expect(batchQuery([{ repo: "acme/app.js", number: 12 }])).toContain(
      'p0: repository(owner: "acme", name: "app.js") { pullRequest(number: 12)',
    );
  });

  it("asks in batches, keeps the answers in a private file, and skips what is up to date", async () => {
    const queries: string[] = [];
    const ask = async (query: string) => {
      queries.push(query);
      const aliases = [...query.matchAll(/(p\d+): repository/gu)].map((match) => match[1]!);
      return {
        data: Object.fromEntries(
          aliases.map((alias) => [
            alias,
            alias === "p1" ? null : { pullRequest: pull("2026-11-24T10:00:00Z", []) },
          ]),
        ),
      };
    };
    const keys = Array.from({ length: 45 }, (_, number) => ({ repo: "acme/app", number }));
    // Not owner/repo: never asked about.
    const odd = [{ repo: 'acme/app") { x }', number: 1 }];

    const first = await refreshPulls([...keys, ...keys, ...odd], path, { ask, now: () => NOW });
    expect(first).toEqual({ asked: 45, answered: 43 });
    expect(queries).toHaveLength(2);
    expect((await NodeFSP.stat(path)).mode & 0o777).toBe(0o600);
    const cache = await readCache(path);
    expect(cache.pulls["acme/app#0"]).toMatchObject({ state: "merged", after: 0 });
    expect(cache.pulls["acme/app#1"]).toEqual({ gone: true, checkedAt: NOW.toISOString() });

    const again = await refreshPulls(keys, path, { ask, now: () => NOW });
    expect(again).toEqual({ asked: 0, answered: 0 });
    expect(queries).toHaveLength(2);
  });

  it("stops at GitHub's rate limit and keeps what it was told", async () => {
    let calls = 0;
    const ask = async (query: string) => {
      calls += 1;
      if (calls > 1)
        return { errors: [{ type: "RATE_LIMITED", message: "API rate limit exceeded" }] };
      const aliases = [...query.matchAll(/(p\d+): repository/gu)].map((match) => match[1]!);
      return {
        data: Object.fromEntries(
          aliases.map((alias) => [alias, { pullRequest: pull("2026-11-24T10:00:00Z", []) }]),
        ),
      };
    };
    const keys = Array.from({ length: 200 }, (_, number) => ({ repo: "acme/app", number }));
    const result = await refreshPulls(keys, path, { ask, now: () => NOW });
    expect(result.stopped).toBe("GitHub's rate limit was reached");
    expect(result.asked).toBe(40);
    expect(Object.keys((await readCache(path)).pulls)).toHaveLength(40);
  });
});
