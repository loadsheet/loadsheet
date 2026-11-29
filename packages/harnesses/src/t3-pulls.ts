// T3 Code's pull requests (`~/.t3/userdata/statev2.sqlite`): each thread lists the pull requests
// linked to it in `$.pullRequests`, with T3's last copy of each one's state. A pull request linked
// from several threads counts once, under the thread that linked it first: its provider and
// model are the agent's that opened it. Its state is from the copy synced last.
//
// Only the machine's own pull requests count: those whose author is the one most of them name, so
// a pull request an agent was only pointed at is left out, as is one first linked after it was
// merged or closed, or one GitHub says was opened before the thread that linked it started, as
// when an agent takes over an old pull request. The author's login stays in SQLite.
//
// T3 stops syncing a pull request's state some time after it is linked, so an open one whose copy
// is more than 7 days old is `stale`, as is one T3 has no copy of, which counts as open.
// `loadsheet usage --github` asks GitHub for the state, dates and commits of each and keeps the
// answers in `github-pulls.json` in loadsheet's cache folder, which the query reads as `$github`.
// A pull request GitHub answered for takes GitHub's state and opening time, and its commits; one
// GitHub did not find keeps T3's state and is no longer stale.
//
// The query picks out the host, repository, number, dates and state with `json_extract`; no title,
// branch or thread id leaves SQLite.
import type { Place, SqliteStore, StoreFact, StoreRow } from "@loadsheet/kit";
import { trimSlash } from "./inventory.ts";
import { count, instantOf, modelName } from "./store-facts.ts";
import { T3_CODE, harnessOf } from "./t3-code.ts";

/** A GitHub repository as T3 names it: `owner/repo`. */
const REPOSITORY = /^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/u;

/** What `loadsheet usage --github` keeps of one pull request. */
export interface GithubPull {
  readonly state: "open" | "merged" | "closed";
  readonly createdAt: string;
  readonly mergedAt?: string;
  readonly closedAt?: string;
  /** Commits in the pull request. */
  readonly commits: number;
  /** Of those, how many were written after it was opened, by their author date. */
  readonly after: number;
  /** When GitHub was asked, as an ISO 8601 timestamp. */
  readonly checkedAt: string;
}

/** A pull request GitHub did not find, such as in a deleted repository or one out of reach. */
export interface GithubGone {
  readonly gone: true;
  readonly checkedAt: string;
}

/** `github-pulls.json`: GitHub's answers by `owner/repo#number`. */
export interface GithubPulls {
  readonly version: 1;
  readonly pulls: Readonly<Record<string, GithubPull | GithubGone>>;
}

/** Where `loadsheet usage --github` keeps GitHub's answers: loadsheet's default cache folder. */
export const githubPullsPath = (place: Place): string =>
  `${trimSlash(place.env.XDG_CACHE_HOME || `${trimSlash(place.home)}/.cache`)}/loadsheet/github-pulls.json`;

const STATES = new Set(["open", "merged", "closed"]);

/** One row of `$github`. */
interface GithubRow {
  readonly k: string;
  readonly s: string | null;
  readonly c: string | null;
  readonly m: string | null;
  readonly n: number | null;
  readonly a: number | null;
}

/**
 * The rows `$github` binds, from `github-pulls.json`; throws on a version it does not know. A pull
 * request GitHub did not find binds with no state, so T3's stands and it is not `stale`.
 */
export const githubRows = (document: unknown): GithubRow[] => {
  const doc = document as Partial<GithubPulls> | null;
  if (doc?.version !== 1 || typeof doc.pulls !== "object" || doc.pulls === null) {
    throw new Error("unknown github-pulls.json");
  }
  return Object.entries(doc.pulls).flatMap(([key, pull]): GithubRow[] =>
    pull && "gone" in pull
      ? pull.gone === true
        ? [{ k: key, s: null, c: null, m: null, n: null, a: null }]
        : []
      : pull && STATES.has(pull.state) && typeof pull.createdAt === "string"
        ? [
            {
              k: key,
              s: pull.state,
              c: pull.createdAt,
              m: pull.mergedAt ?? null,
              n: count(pull.commits),
              a: count(pull.after),
            },
          ]
        : [],
  );
};

const FIELD = (name: string, path: string) => `json_extract(pr.value, '$.${path}') AS ${name}`;

// Every link of a pull request to a thread; the first link and the latest copy of each; the author
// most of them name; and the filter that keeps the machine's own, opened before they were linked.
const LINKS = `WITH links AS MATERIALIZED (SELECT t.default_provider AS provider,
  json_extract(t.payload_json, '$.modelSelection.model') AS model, t.created_at AS started,
  ${[
    ["host", "host"],
    ["repo", "repository"],
    ["number", "number"],
    ["linked", "linkedAt"],
    ["state", "snapshot.state"],
    ["synced", "snapshot.syncedAt"],
    ["merged", "snapshot.mergedAt"],
    ["closed", "snapshot.closedAt"],
    ["author", "snapshot.author.login"],
  ]
    .map(([name, path]) => FIELD(name!, path!))
    .join(",\n  ")}
FROM orchestration_v2_projection_threads t, json_each(t.payload_json, '$.pullRequests') pr
WHERE json_array_length(t.payload_json, '$.pullRequests') > 0),
first AS (SELECT *, row_number() OVER (PARTITION BY host, repo, number ORDER BY linked) AS n FROM links),
latest AS (SELECT *, row_number() OVER (PARTITION BY host, repo, number ORDER BY synced DESC) AS n FROM links),
me AS (SELECT author FROM latest WHERE n = 1 AND author IS NOT NULL
  GROUP BY author ORDER BY count(*) DESC LIMIT 1)`;
const OWN = `f.n = 1 AND (l.author IS NULL OR l.author = (SELECT author FROM me))
  AND NOT coalesce(l.state IN ('merged', 'closed') AND f.linked > coalesce(l.merged, l.closed), 0)`;
const LATEST = "l.host IS f.host AND l.repo IS f.repo AND l.number IS f.number AND l.n = 1";

/** The pull requests the store counts, one row each. */
export const PULLS_QUERY = `${LINKS},
github AS (SELECT json_extract(value, '$.k') AS k, json_extract(value, '$.s') AS s,
  json_extract(value, '$.c') AS c, json_extract(value, '$.m') AS m,
  json_extract(value, '$.n') AS commits, json_extract(value, '$.a') AS after
FROM json_each($github))
SELECT f.provider, f.model, f.repo, coalesce(g.c, f.linked) AS opened,
  coalesce(g.s, l.state, 'open') AS state, coalesce(g.m, l.merged) AS merged,
  g.k IS NULL AND coalesce(l.state, 'open') = 'open'
    AND (l.synced IS NULL OR julianday('now') - julianday(l.synced) > 7) AS stale,
  g.commits, g.after
FROM first f JOIN latest l ON ${LATEST}
LEFT JOIN github g ON f.host = 'github.com' AND g.k = f.repo || '#' || f.number
WHERE ${OWN} AND f.linked >= $since
  AND (g.c IS NULL OR julianday(g.c) >= julianday(f.started))`;

/**
 * The GitHub pull requests the store counts, as `owner/repo`, number and T3's last state, for
 * `loadsheet usage --github` to ask GitHub about. Binds no parameter.
 */
export const PULL_KEYS_QUERY = `${LINKS}
SELECT f.repo, f.number, l.state FROM first f JOIN latest l ON ${LATEST}
WHERE ${OWN} AND f.host = 'github.com'`;

const rowFacts = (row: StoreRow): StoreFact[] => {
  const harness = harnessOf(row.provider);
  const opened = instantOf(row.opened);
  const project = row.repo;
  const state = row.state;
  if (!harness || !opened || typeof project !== "string" || !REPOSITORY.test(project)) return [];
  if (state !== "open" && state !== "merged" && state !== "closed") return [];
  const merged = state === "merged" ? instantOf(row.merged) : undefined;
  const checked = row.commits !== null && row.commits !== undefined;
  return [
    {
      type: "usage-pull",
      harness,
      day: opened.day,
      via: T3_CODE,
      project,
      model: modelName(row.model),
      state,
      ...(state === "open" && count(row.stale) ? { stale: true } : {}),
      ...(merged ? { mergeSeconds: Math.max(0, Math.round((merged.ms - opened.ms) / 1000)) } : {}),
      ...(checked ? { commits: count(row.commits), commitsAfterOpen: count(row.after) } : {}),
    },
  ];
};

/** T3 Code's database read for the pull requests its agents opened. */
export const t3Pulls: SqliteStore & { readonly harness: string } = {
  kind: "sqlite",
  harness: T3_CODE,
  name: "statev2.sqlite",
  path: (place) => `${trimSlash(place.home)}/.t3/userdata/statev2.sqlite`,
  inputs: [{ param: "$github", path: githubPullsPath, read: githubRows }],
  query: PULLS_QUERY,
  since: "iso",
  facts: (rows) => rows.flatMap(rowFacts),
};
