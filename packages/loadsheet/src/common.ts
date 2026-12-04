// What every loadsheet command shares: how it fails, colours its text and reads an error.
import { styleText } from "node:util";
import type { Style } from "@loadsheet/core";
import pkg from "../package.json" with { type: "json" };

/** The Report's and the scan cache's `tool`: every command shares one cache. */
export const TOOL = `loadsheet@${pkg.version}`;

/** The worker `scanMachine` reads transcripts on: built next to this module, or beside its source when run from it. */
export const SCAN_WORKER = new URL(
  `./scan-worker.${import.meta.url.endsWith(".ts") ? "ts" : "mjs"}`,
  import.meta.url,
);

/** Writes `message` to stderr and exits with `code`. */
export function exit(message: string, code = 2): never {
  process.stderr.write(`${message}\n`);
  process.exit(code);
}

/** A usage error: the reason and `usage`, exit 2. */
export const usageError =
  (usage: string) =>
  (message: string): never =>
    exit(`${message}\n\n${usage}`);

export const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

/** A Node error's `code`, such as `ENOENT`. */
export const codeOf = (error: unknown): unknown =>
  error instanceof Error && "code" in error ? error.code : undefined;

/** `value`'s fields when it is an object other than an array, as parsed JSON's objects are. */
export const fieldsOf = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : undefined;

/** Colour when stdout is a terminal, unless NO_COLOR says otherwise; FORCE_COLOR asks for it. */
export const terminalStyle = (): Style | undefined => {
  const { FORCE_COLOR, NO_COLOR, TERM } = process.env;
  const colour =
    FORCE_COLOR === undefined
      ? !NO_COLOR && process.stdout.isTTY === true && TERM !== "dumb"
      : FORCE_COLOR !== "0" && FORCE_COLOR !== "false";
  return colour ? (format, text) => styleText(format, text, { validateStream: false }) : undefined;
};
