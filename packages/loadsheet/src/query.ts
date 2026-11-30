// `loadsheet usage query`: a named query, or one SELECT with --sql, over typed tables built from the
// scan cache's Tally and the installed Items of this machine; `loadsheet usage audit`: every named
// query, one after another. Nothing here leaves the machine.
import { styleText, parseArgs } from "node:util";
import {
  findQuery,
  queries,
  queryTables,
  renderQuery,
  renderQueryList,
  type QueryAnswer,
  type QuerySection,
  type Style,
  type StorePull,
  type TallyPart,
} from "@loadsheet/core";
import { harnesses, sessionDrivers, t3Pulls } from "@loadsheet/harnesses";
import { scanMachine } from "@loadsheet/kit/node";
import pkg from "../package.json" with { type: "json" };
import { scanProgress } from "./progress.ts";
import { runSql, SqlError, sqlSchema } from "./sql.ts";

/** Days a query reads when --since is not given, as the default report's window. */
const DEFAULT_DAYS = 30;
const DAY = /^\d{4}-\d{2}-\d{2}$/u;

const usage = `loadsheet ${pkg.version}
Answers a question about this machine's usage history from loadsheet's scan cache.

Usage: loadsheet usage query                     List the named queries
       loadsheet usage query <id> [options]      Run one
       loadsheet usage query --sql "<select>"    Run one SELECT over the tables (experimental)
       loadsheet usage audit [options]           Run every named query, each with its join coverage

Named queries: ${queries.map((query) => query.id).join(", ")}.

Options:
  --since <YYYY-MM-DD>     First day to read, UTC (default ${DEFAULT_DAYS} days ago)
  --until <YYYY-MM-DD>     Last day to read, UTC (default today)
  --split-at <YYYY-MM-DD>  Count the days before it and from it apart, such as the day of a change
  --harness <id>           Only this harness, repeatable
  --sql "<select>"         One read-only SELECT over the tables below, in an in-memory database.
                           Requires node:sqlite with setAuthorizer (for example, Node 24.10+).
                           Experimental: tables and columns may change in any release
  --json                   Print the answer as JSON
  --no-cache               Read every transcript in full and write no cache
  -h, --help               Print this help

Tables (days are UTC; tokens are counted on the day of the request, runs on the day of their first
request, wakes on the day they were written, pulls on the day they were opened, and sessions, skill
calls and first turns on the day the session started; project is as the transcript has it):
${sqlSchema()}

Every answer says how much of each join found its other side.
`;

function fail(message: string): never {
  process.stderr.write(`${message}\n\n${usage}`);
  process.exit(2);
}

const today = () => new Date().toISOString().slice(0, 10);
const daysBefore = (day: string, days: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
const daysFrom = (since: string, until: string) =>
  Math.round((Date.parse(`${until}T00:00:00Z`) - Date.parse(`${since}T00:00:00Z`)) / 86_400_000) +
  1;

const dayFlag = (name: string, value: string | undefined) => {
  if (value === undefined) return undefined;
  const date = new Date(`${value}T00:00:00Z`);
  if (!DAY.test(value) || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value)
    fail(`--${name} takes a day as YYYY-MM-DD, got ${value}`);
  return value;
};

/** The SQL result as one table in the same style as a named query's. */
const sqlAnswer = (columns: string[], rows: (string | number | null)[][]): QueryAnswer => {
  const section: QuerySection = {
    title: "Result",
    columns: columns.map((label, index) => ({ key: String(index), label })),
    rows: rows.map((row) => Object.fromEntries(row.map((value, index) => [String(index), value]))),
  };
  return { sections: [section], coverage: [], notes: [`${rows.length} rows`] };
};

/** `audit` runs every named query in turn, from one scan, and takes no id or --sql. */
export async function run(argv: string[], { audit = false } = {}): Promise<void> {
  let args;
  try {
    args = parseArgs({
      args: argv,
      allowPositionals: true,
      options: {
        since: { type: "string" },
        until: { type: "string" },
        "split-at": { type: "string" },
        harness: { type: "string", multiple: true },
        sql: { type: "string" },
        json: { type: "boolean" },
        "no-cache": { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    });
  } catch (error) {
    fail((error as Error).message);
  }
  const { values, positionals } = args;
  if (values.help) {
    process.stdout.write(usage);
    return;
  }
  const colour = (() => {
    const { FORCE_COLOR, NO_COLOR, TERM } = process.env;
    if (FORCE_COLOR !== undefined) return FORCE_COLOR !== "0" && FORCE_COLOR !== "false";
    if (NO_COLOR) return false;
    return process.stdout.isTTY === true && TERM !== "dumb";
  })();
  const style: Style | undefined = colour
    ? (format, text) => styleText(format, text, { validateStream: false })
    : undefined;

  if (audit && positionals.length) fail("usage audit runs every named query; it takes no id");
  if (audit && values.sql !== undefined)
    fail("usage audit runs the named queries; --sql is for usage query");
  if (positionals.length > 1) fail(`Expected at most one query id, got ${positionals.length}`);
  const id = positionals[0];
  if (id !== undefined && values.sql !== undefined) fail("Give a query id or --sql, not both");
  if (values.sql !== undefined && values["split-at"] !== undefined)
    fail("--split-at is for a named query; with --sql, compare days in the SELECT");
  if (!audit && id === undefined && values.sql === undefined) {
    if (values.json) {
      process.stdout.write(
        `${JSON.stringify(
          queries.map(({ id, title, why, when, related }) => ({ id, title, why, when, related })),
          null,
          2,
        )}\n`,
      );
    } else process.stdout.write(renderQueryList(queries, style));
    return;
  }
  const query = id === undefined ? undefined : findQuery(id);
  if (id !== undefined && !query)
    fail(`Unknown query ${id}; the named queries are ${queries.map((each) => each.id).join(", ")}`);
  for (const harness of values.harness ?? [])
    if (!harnesses.some((each) => each.id === harness)) fail(`Unknown harness ${harness}`);

  const currentDay = today();
  const until = dayFlag("until", values.until) ?? currentDay;
  const since = dayFlag("since", values.since) ?? daysBefore(until, DEFAULT_DAYS - 1);
  const splitAt = dayFlag("split-at", values["split-at"]);
  if (since > until) fail(`--since ${since} is after --until ${until}`);
  const days = Math.max(1, daysFrom(since, currentDay));

  let parts: TallyPart[] = [];
  let stores: { pulls: readonly StorePull[] } = { pulls: [] };
  const progress = scanProgress();
  try {
    // The cache is shared with every other command: the same tool, so the same cached tallies.
    await scanMachine({
      harnesses,
      drivers: sessionDrivers,
      // Read for the pull requests alone: the `pulls` table, joined to threads by their hash.
      stores: [t3Pulls],
      days,
      tool: `loadsheet@${pkg.version}`,
      onProgress: progress.update,
      worker: new URL(
        `./scan-worker.${import.meta.url.endsWith(".ts") ? "ts" : "mjs"}`,
        import.meta.url,
      ),
      ...(values["no-cache"] ? { cacheDir: false as const } : {}),
      onTallies: (read, stored) => {
        parts = read.map(({ harness, items, tally }) => ({ harness, items, tally }));
        stores = stored;
      },
    });
  } catch (error) {
    progress.stop();
    process.stderr.write(`Cannot scan this machine: ${(error as Error).message}\n`);
    process.exit(1);
  }
  progress.stop();
  const tables = queryTables(
    parts,
    {
      since,
      until,
      ...(values.harness ? { harnesses: values.harness } : {}),
    },
    stores,
  );
  const range = { since, until };

  if (values.sql !== undefined) {
    let result;
    try {
      result = await runSql(tables, values.sql);
    } catch (error) {
      if (!(error instanceof SqlError)) throw error;
      process.stderr.write(`--sql: ${error.message}\n`);
      process.exit(2);
    }
    if (values.json) {
      process.stdout.write(
        `${JSON.stringify({ experimental: true, range, ...result }, null, 2)}\n`,
      );
      return;
    }
    const answer = sqlAnswer(result.columns, result.rows);
    process.stdout.write(
      renderQuery(
        {
          id: "sql",
          title: "SQL (experimental)",
          why: "",
          when: "",
          related: [],
          run: () => answer,
        },
        answer,
        { tool: `loadsheet ${pkg.version}`, range: `${since} to ${until}`, layout: "full" },
        style,
      ),
    );
    return;
  }

  if (audit) {
    const answers = queries.map((each) => ({
      query: each,
      answer: each.run(tables, splitAt ? { splitAt } : {}),
    }));
    if (values.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            range,
            ...(splitAt ? { splitAt } : {}),
            queries: answers.map(({ query, answer }) => ({ query: query.id, ...answer })),
          },
          null,
          2,
        )}\n`,
      );
      return;
    }
    process.stdout.write(
      answers
        .map(({ query, answer }) =>
          renderQuery(
            query,
            answer,
            { tool: `loadsheet ${pkg.version}`, range: `${since} to ${until}` },
            style,
          ),
        )
        .join("\n"),
    );
    return;
  }

  const answer = query!.run(tables, splitAt ? { splitAt } : {});
  if (values.json) {
    process.stdout.write(
      `${JSON.stringify(
        { query: query!.id, range, ...(splitAt ? { splitAt } : {}), ...answer },
        null,
        2,
      )}\n`,
    );
    return;
  }
  process.stdout.write(
    renderQuery(
      query!,
      answer,
      { tool: `loadsheet ${pkg.version}`, range: `${since} to ${until}` },
      style,
    ),
  );
}
