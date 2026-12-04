import type { Day } from "@loadsheet/schema";
import type { QueryTables } from "./tables.ts";

/** How a column's numbers are written in text; JSON keeps the raw number. */
export type ColumnFormat = "count" | "tokens" | "usd" | "percent" | "chars";

export interface QueryColumn {
  key: string;
  label: string;
  /** Absent for a name. */
  format?: ColumnFormat;
}

export type QueryValue = string | number | null;
export type QueryRow = Record<string, QueryValue>;

/** One titled table of a query's answer. */
export interface QuerySection {
  title: string;
  columns: QueryColumn[];
  rows: QueryRow[];
  keepNames?: boolean;
}

/**
 * How much of a join found its other side: `matched` of `total` `unit`s. A query prints it so a
 * row that matched nothing is never read as zero.
 */
export interface JoinCoverage {
  join: string;
  matched: number;
  total: number;
  unit: string;
}

export interface QueryAnswer {
  sections: QuerySection[];
  coverage: JoinCoverage[];
  notes: string[];
}

export interface QueryOptions {
  /** Rows on this day and after count apart from those before it. */
  splitAt?: Day;
}

/** A question about usage history, answered from the query tables alone. */
export interface NamedQuery {
  id: string;
  title: string;
  /** What the answer is for. */
  why: string;
  /** When to run it. */
  when: string;
  /** Ids of queries that answer the next question. */
  related: readonly string[];
  run: (tables: QueryTables, options: QueryOptions) => QueryAnswer;
}

export const defineQuery = (query: NamedQuery): NamedQuery => query;

/** The periods `splitAt` makes, each with a test for a day; one period without it. */
export const periods = (splitAt: Day | undefined): { name: string; has: (day: Day) => boolean }[] =>
  splitAt
    ? [
        { name: `before ${splitAt}`, has: (day) => day < splitAt },
        { name: `from ${splitAt}`, has: (day) => day >= splitAt },
      ]
    : [{ name: "", has: () => true }];

/** `title`, then `, period` when there is one. */
export const titled = (title: string, period: string) => (period ? `${title}, ${period}` : title);

/** Percent of `part` in `whole`, to one decimal; 0 when `whole` is. */
export const percentOf = (part: number, whole: number) =>
  whole ? Math.round((part / whole) * 1000) / 10 : 0;
