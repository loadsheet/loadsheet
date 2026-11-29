// `--github`: asks GitHub, through the GitHub CLI, for the state, dates and commits of the pull
// requests T3 Code's agents opened, and keeps the answers in `github-pulls.json` in loadsheet's
// cache folder, which T3's pull-request store reads. Only `owner/repo#number` goes to GitHub, and
// only for pull requests not asked about yet, or still open when last asked more than an hour ago.
import { execFile } from "node:child_process";
import { chmod, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  githubPullsPath,
  PULL_KEYS_QUERY,
  type GithubPull,
  type GithubPulls,
} from "@loadsheet/harnesses";
import type { Place } from "@loadsheet/kit";
import { querySqlite } from "@loadsheet/kit/node";

/** Pull requests asked about in one GraphQL query: about 16 of GitHub's 5,000 points an hour. */
const BATCH = 40;
/** Queries in flight at once. */
const PARALLEL = 4;
/** Commits read from the end of each pull request: those written after it opened come last. */
const COMMITS = 40;
const HOUR_MS = 3_600_000;
/** How long a pull request GitHub did not find is not asked about again. */
const GONE_MS = 7 * 24 * HOUR_MS;

const REPOSITORY = /^([A-Za-z0-9][A-Za-z0-9-]*)\/([A-Za-z0-9._-]+)$/u;

/** A kept answer, or a pull request GitHub did not find. */
type Kept = GithubPull | { readonly gone: true; readonly checkedAt: string };
interface Cache {
  readonly version: 1;
  pulls: Record<string, Kept>;
}

export interface PullKey {
  readonly repo: string;
  readonly number: number;
}

/** What one refresh did, for its line on stderr. */
export interface Refreshed {
  readonly asked: number;
  readonly answered: number;
  /** Why it stopped before asking about every pull request, when it did. */
  readonly stopped?: string;
}

const keyOf = (pull: PullKey) => `${pull.repo}#${pull.number}`;

/** The cache file's contents, or an empty cache when it is missing or not one loadsheet wrote. */
export const readCache = async (path: string): Promise<Cache> => {
  try {
    const doc = JSON.parse(await readFile(path, "utf8")) as Partial<GithubPulls>;
    if (doc.version === 1 && doc.pulls && typeof doc.pulls === "object") {
      return { version: 1, pulls: { ...(doc.pulls as Record<string, Kept>) } };
    }
  } catch {}
  return { version: 1, pulls: {} };
};

const writeCache = async (path: string, cache: Cache) => {
  await mkdir(dirname(path), { recursive: true });
  const temporary = `${path}.${process.pid}.tmp`;
  await writeFile(temporary, `${JSON.stringify(cache)}\n`, { mode: 0o600 });
  await chmod(temporary, 0o600);
  await rename(temporary, path);
};

/** Whether `pull` needs asking about at `now`: never asked, open an hour ago, or gone a week ago. */
export const stale = (kept: Kept | undefined, now: number): boolean => {
  if (!kept) return true;
  const age = now - Date.parse(kept.checkedAt);
  if (!Number.isFinite(age)) return true;
  if ("gone" in kept) return age > GONE_MS;
  return kept.state === "open" && age > HOUR_MS;
};

/** One GraphQL query for `pulls`, each under the alias `p<index>`. */
export const batchQuery = (pulls: readonly PullKey[]): string => {
  const fields = pulls.map((pull, index) => {
    const [, owner, name] = REPOSITORY.exec(pull.repo)!;
    return `p${index}: repository(owner: "${owner}", name: "${name}") { pullRequest(number: ${pull.number}) { state createdAt mergedAt closedAt commits(last: ${COMMITS}) { totalCount nodes { commit { authoredDate } } } } }`;
  });
  return `query { ${fields.join("\n")} }`;
};

interface PullNode {
  state?: string;
  createdAt?: string;
  mergedAt?: string | null;
  closedAt?: string | null;
  commits?: { totalCount?: number; nodes?: { commit?: { authoredDate?: string } }[] };
}

/** A pull request as GitHub answered for it, as the cache keeps it; undefined when it did not find it. */
export const keptOf = (node: PullNode | null | undefined, checkedAt: string): Kept | undefined => {
  const state = node?.state?.toLowerCase();
  if (!node || !node.createdAt || (state !== "open" && state !== "merged" && state !== "closed"))
    return undefined;
  const opened = Date.parse(node.createdAt);
  const after = (node.commits?.nodes ?? []).filter(
    (each) => Date.parse(each.commit?.authoredDate ?? "") > opened,
  ).length;
  return {
    state,
    createdAt: node.createdAt,
    ...(node.mergedAt ? { mergedAt: node.mergedAt } : {}),
    ...(node.closedAt ? { closedAt: node.closedAt } : {}),
    commits: node.commits?.totalCount ?? 0,
    after,
    checkedAt,
  };
};

/** Runs `gh api graphql`; resolves to its parsed output, which holds `data` even when some of it failed. */
type Ask = (query: string) => Promise<{ data?: Record<string, unknown>; errors?: unknown[] }>;

const askGh: Ask = (query) =>
  new Promise((resolve, reject) => {
    execFile(
      "gh",
      ["api", "graphql", "-f", `query=${query}`],
      { maxBuffer: 32 * 1024 * 1024 },
      (error, stdout, stderr) => {
        if ((error as NodeJS.ErrnoException | null)?.code === "ENOENT") {
          reject(new Error("the GitHub CLI, gh, is not installed"));
          return;
        }
        try {
          resolve(JSON.parse(stdout));
        } catch {
          reject(new Error(stderr.trim().split("\n")[0] || "gh api graphql failed"));
        }
      },
    );
  });

const isRateLimit = (errors: unknown[] | undefined) =>
  (errors ?? []).some((error) => {
    const { type, message } = (error ?? {}) as { type?: string; message?: string };
    return type === "RATE_LIMITED" || /rate limit/iu.test(message ?? "");
  });

/**
 * Asks GitHub about the pull requests in `pulls` that need it and keeps the answers in the cache
 * at `path`. It stops at the first query that fails as a whole, such as for GitHub's rate limit,
 * and keeps what it was told before.
 */
export const refreshPulls = async (
  pulls: readonly PullKey[],
  path: string,
  options: { ask?: Ask; now?: () => Date; onProgress?: (done: number, total: number) => void } = {},
): Promise<Refreshed> => {
  const ask = options.ask ?? askGh;
  const now = options.now ?? (() => new Date());
  const cache = await readCache(path);
  const start = now().getTime();
  const wanted = [
    ...new Map(
      pulls
        .filter((pull) => REPOSITORY.test(pull.repo) && Number.isInteger(pull.number))
        .map((pull) => [keyOf(pull), pull]),
    ).values(),
  ].filter((pull) => stale(cache.pulls[keyOf(pull)], start));
  const batches: PullKey[][] = [];
  for (let index = 0; index < wanted.length; index += BATCH)
    batches.push(wanted.slice(index, index + BATCH));
  let answered = 0;
  let done = 0;
  let stopped: string | undefined;
  const next = async (): Promise<void> => {
    while (!stopped) {
      const batch = batches.shift();
      if (!batch) return;
      try {
        const reply = await ask(batchQuery(batch));
        if (!reply.data && isRateLimit(reply.errors)) {
          stopped = "GitHub's rate limit was reached";
          return;
        }
        if (!reply.data) {
          stopped = "GitHub gave no answer";
          return;
        }
        const checkedAt = now().toISOString();
        batch.forEach((pull, index) => {
          const repository = reply.data?.[`p${index}`] as { pullRequest?: PullNode } | null;
          const kept = keptOf(repository?.pullRequest, checkedAt);
          cache.pulls[keyOf(pull)] = kept ?? { gone: true, checkedAt };
          if (kept) answered += 1;
        });
      } catch (error) {
        stopped = (error as Error).message;
        return;
      }
      done += batch.length;
      options.onProgress?.(done, wanted.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(PARALLEL, batches.length) }, next));
  if (done) await writeCache(path, cache);
  return { asked: done, answered, ...(stopped ? { stopped } : {}) };
};

/** The GitHub pull requests T3 Code's agents opened on this machine; none when it has no database. */
export const t3PullKeys = async (place: Place): Promise<PullKey[]> => {
  const rows = await querySqlite(`${place.home}/.t3/userdata/statev2.sqlite`, PULL_KEYS_QUERY, {});
  if (typeof rows === "string") return [];
  return rows.flatMap((row) =>
    typeof row.repo === "string" &&
    (typeof row.number === "number" || typeof row.number === "bigint")
      ? [{ repo: row.repo, number: Number(row.number) }]
      : [],
  );
};

/**
 * `--github` for this machine: lists T3's pull requests, asks GitHub, and says how it went on
 * `write`, with a progress line when `tty`.
 */
export const githubRefresh = async (
  place: Place,
  write: (text: string) => void,
  tty: boolean,
): Promise<void> => {
  const keys = await t3PullKeys(place);
  if (!keys.length) {
    write("--github: T3 Code lists no pull request on this machine\n");
    return;
  }
  const result = await refreshPulls(
    keys,
    githubPullsPath(place),
    tty
      ? {
          onProgress: (done: number, total: number) =>
            write(`\r--github: asked about ${done} of ${total} pull requests`),
        }
      : {},
  );
  if (tty && result.asked) write("\n");
  const told = result.asked
    ? `asked GitHub about ${result.asked} pull requests, ${result.answered} found`
    : "every pull request is up to date";
  write(`--github: ${told}${result.stopped ? `; stopped: ${result.stopped}` : ""}\n`);
};
