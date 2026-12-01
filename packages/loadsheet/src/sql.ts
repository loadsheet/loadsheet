// `loadsheet usage query --sql`: one SELECT over the query tables, in an in-memory SQLite database
// that holds nothing else. Experimental. The database is never written to disk, and an authorizer
// lets a statement only select, read columns, call functions and recurse: no write, ATTACH,
// PRAGMA or schema change gets past `prepare`.
import { QUERY_TABLES, type QueryTables } from "@loadsheet/core";

export interface SqlResult {
  columns: string[];
  rows: (string | number | null)[][];
}

/** A statement the authorizer or the one-statement check refused, or SQLite could not compile. */
export class SqlError extends Error {}

type Sqlite = typeof import("node:sqlite");

const SQL_TYPES = { text: "TEXT", integer: "INTEGER", real: "REAL" } as const;

/** `sql` with its comments taken out: what is left after the statement must be nothing else. */
const withoutComments = (sql: string) =>
  sql.replace(/--[^\n]*/gu, " ").replace(/\/\*[\s\S]*?(?:\*\/|$)/gu, " ");

/** Runs one read-only SELECT over the tables. Throws SqlError when it is anything else. */
export const runSql = async (tables: QueryTables, sql: string): Promise<SqlResult> => {
  let sqlite: Sqlite;
  try {
    sqlite = await import("node:sqlite");
  } catch {
    throw new SqlError("--sql needs node:sqlite, unflagged from Node 22.13");
  }
  const { DatabaseSync, constants } = sqlite;
  if (typeof DatabaseSync.prototype.setAuthorizer !== "function")
    throw new SqlError("node:sqlite with setAuthorizer is required (for example, Node 24.10+)");
  if (!withoutComments(sql).trim()) throw new SqlError("--sql takes one SELECT statement");
  const db = new DatabaseSync(":memory:");
  try {
    db.exec("BEGIN");
    for (const table of QUERY_TABLES) {
      const columns = Object.entries(table.columns);
      db.exec(
        `CREATE TABLE ${table.name} (${columns.map(([name, type]) => `"${name}" ${SQL_TYPES[type]}`).join(", ")})`,
      );
      const insert = db.prepare(
        `INSERT INTO ${table.name} VALUES (${columns.map(() => "?").join(", ")})`,
      );
      for (const row of tables[table.key] as unknown as Record<string, string | number | null>[])
        insert.run(...columns.map(([name]) => row[name] ?? null));
    }
    db.exec("COMMIT");
    db.exec("PRAGMA temp_store = MEMORY; PRAGMA query_only = ON");
    const allowed = new Set([
      constants.SQLITE_SELECT,
      constants.SQLITE_READ,
      constants.SQLITE_FUNCTION,
      constants.SQLITE_RECURSIVE,
    ]);
    db.setAuthorizer((action) =>
      allowed.has(action) ? constants.SQLITE_OK : constants.SQLITE_DENY,
    );
    let statement;
    try {
      statement = db.prepare(sql);
    } catch (error) {
      throw new SqlError((error as Error).message);
    }
    // prepare compiles the first statement only; anything after it is refused, not dropped.
    if (withoutComments(sql.slice(statement.sourceSQL.length)).trim())
      throw new SqlError("--sql takes one SELECT statement");
    statement.setReturnArrays(true);
    const columns = statement.columns().map((column) => column.name);
    let all;
    try {
      all = statement.all() as unknown as unknown[][];
    } catch (error) {
      // A table-valued PRAGMA such as pragma_table_info is denied when it runs, not when prepared.
      throw new SqlError((error as Error).message);
    }
    const rows = all.map((row) =>
      row.map((value) =>
        typeof value === "string" || typeof value === "number" || value === null
          ? value
          : typeof value === "bigint"
            ? Number(value)
            : null,
      ),
    );
    return { columns, rows };
  } finally {
    db.close();
  }
};

/** The tables and their columns, for the help. */
export const sqlSchema = () =>
  QUERY_TABLES.map((table) => `  ${table.name}(${Object.keys(table.columns).join(", ")})`).join(
    "\n",
  );
