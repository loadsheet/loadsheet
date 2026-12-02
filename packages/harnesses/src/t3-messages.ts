// The T3 Code thread each session of the walk belongs to, and the thread that opened it. T3 Code
// runs a harness's session as a provider thread of one of its own threads: a thread holds several
// after a provider switch, and a delegated child is a thread of its own whose lineage names the
// thread that opened it, on whatever harness that one runs. `readMessages` hands out a session
// under its harness's own id, so two sessions of one T3 thread, or a parent and its child, look
// unrelated until a caller joins them here by `SessionMessages.thread`.
//
// The native ids are the ones T3's titles and pull requests are keyed by (`NATIVE_THREADS` in
// `t3-code.ts`), with the Claude session a thread's runtime last resumed where no provider thread
// names it (`RESUMED_SESSIONS`). An id leaves SQLite only to be hashed; a title is returned to the
// caller in memory, cut as a Scan cuts it, and goes nowhere else.
import { threadHash, threadTitle, type Place, type StoreRow } from "@loadsheet/kit";
import { readDatabase } from "@loadsheet/kit/messages";
import { piSessionId } from "./pi-transcripts.ts";
import { harnessOf, NATIVE_THREADS, PI_REFS, RESUMED_SESSIONS, t3StatePath } from "./t3-code.ts";

/**
 * The T3 Code thread a session belongs to.
 *
 * @experimental
 */
export interface T3Thread {
  /** The harness that ran the session, such as `claude-code`: `SessionMessages.harness`. */
  readonly harness: string;
  /** The T3 thread, as `threadHash` gives its id: the same for every session of the thread. */
  readonly thread: string;
  /** The T3 thread's title, cut as a Scan cuts one (`threadTitle`); absent when it has none. */
  readonly title?: string;
  /**
   * The T3 thread that opened this one, as `threadHash` gives its id: the `thread` of that
   * thread's own sessions, on whatever harness they ran. Absent when T3 records none.
   */
  readonly opener?: string;
  /**
   * How it was opened, with `opener`: `subagent` a thread an agent delegated to, `fork` a copy of
   * the opener's conversation, `other` a relationship this version has no name for.
   */
  readonly relation?: "subagent" | "fork" | "other";
}

const LINEAGE = (field: string) => `json_extract(t.payload_json, '$.lineage.${field}')`;
const THREAD = `t.thread_id AS thread, t.title AS title, t.updated_at AS at,
  ${LINEAGE("parentThreadId")} AS opener, ${LINEAGE("relationshipToParent")} AS relation`;

// A session a provider thread names comes after one only a runtime resumed, and a thread updated
// later after an earlier one, so the last row of a session is the one to keep.
const THREADS = `WITH ${PI_REFS}, ${NATIVE_THREADS}
SELECT n.provider AS provider, n.id AS id, 1 AS named, ${THREAD}
FROM native_threads n
JOIN orchestration_v2_projection_threads t ON t.thread_id = n.app
UNION ALL
SELECT 'claudeAgent', r.id, 0, ${THREAD}
FROM (${RESUMED_SESSIONS}) r
JOIN orchestration_v2_projection_threads t ON t.thread_id = r.thread_id
WHERE r.id IS NOT NULL
ORDER BY named, at, id`;

const text = (value: StoreRow[string] | undefined): string | undefined =>
  typeof value === "string" && value ? value : undefined;

const threadOf = (row: StoreRow): [session: string, thread: T3Thread] | undefined => {
  const harness = harnessOf(row.provider);
  const native = text(row.id);
  const id = native && harness === "pi" ? piSessionId(native) : native;
  const thread = text(row.thread);
  if (!harness || !id || !thread) return undefined;
  const title = threadTitle(row.title);
  const opener = text(row.opener);
  // A lineage older than the relationship names only the parent, which was a subagent's.
  const relation = row.relation ?? "subagent";
  return [
    threadHash(id),
    {
      harness,
      thread: threadHash(thread),
      ...(title ? { title } : {}),
      ...(opener && opener !== thread
        ? {
            opener: threadHash(opener),
            relation: relation === "subagent" || relation === "fork" ? relation : "other",
          }
        : {}),
    },
  ];
};

/**
 * The T3 Code thread of each session T3 drove, keyed by the session's thread as the walk names it
 * (`SessionMessages.thread`, the `threadHash` of the harness's own session id). Sessions with the
 * same `thread` are one T3 thread's, and a session whose `opener` is another's `thread` was opened
 * by it, also when the two ran on different harnesses.
 *
 * It reads T3 Code's database once, read-only, and writes nothing. No database gives an empty
 * map; one that is there and cannot be read throws an error that names its path. Call it before
 * or after a walk: it is not part of `readMessages`, and a session T3 did not drive has no entry.
 *
 * @experimental The shape may change in any release while it is used by one program.
 */
export const t3Threads = async (place: Place): Promise<ReadonlyMap<string, T3Thread>> => {
  const threads = new Map<string, T3Thread>();
  for (const row of await readDatabase(t3StatePath(place), THREADS)) {
    const found = threadOf(row);
    if (found) threads.set(...found);
  }
  return threads;
};
