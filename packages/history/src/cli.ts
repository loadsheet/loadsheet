#!/usr/bin/env node
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import { parseArgs } from "node:util";
import { readHistory } from "./index.ts";

const USAGE = `Usage: loadsheet-history [--since 7d] [--until <date>] [--out <file>]

Writes your prompts and each session's last agent reply from Claude Code, Codex and Pi as JSONL,
one row per line, oldest first. Piped, it writes to stdout; in a terminal, to history.jsonl.

  --since  How far back: 7d, 12h, or a date such as 2026-11-01. Default 7d: it reads every
           transcript written since, so a long span can take minutes.
  --until  Where to stop, the same way. Default now.
  --out    A new file to write (existing paths are refused); - for stdout.`;

const DAY = 24 * 60 * 60_000;

/** `30d`, `12h` or anything `Date.parse` reads, as epoch milliseconds. */
const parseWhen = (value: string, now: number): number => {
  const ago = /^(\d+)([dh])$/.exec(value);
  if (ago) return now - Number(ago[1]) * (ago[2] === "d" ? DAY : DAY / 24);
  const at = Date.parse(value);
  if (Number.isNaN(at)) throw new Error(`Not a time: ${value}. Use 30d, 12h or a date.`);
  return at;
};

const main = async () => {
  const { values } = parseArgs({
    options: {
      since: { type: "string", default: "7d" },
      until: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean", short: "h" },
    },
  });
  if (values.help) return console.log(USAGE);
  const now = Date.now();
  const since = parseWhen(values.since, now);
  const until = values.until === undefined ? now : parseWhen(values.until, now);
  const out = values.out ?? (process.stdout.isTTY ? "history.jsonl" : "-");

  const rows = await readHistory({
    place: { home: NodeOS.homedir(), env: process.env, cwd: process.cwd() },
    since,
    until,
  });
  const jsonl = rows.map((row) => `${JSON.stringify(row)}\n`).join("");
  // A reader that stops early, such as `| head`, closes the pipe: that is not a failure.
  process.stdout.on("error", (error: NodeJS.ErrnoException) => {
    if (error.code !== "EPIPE") throw error;
  });
  if (out === "-") process.stdout.write(jsonl);
  else NodeFS.writeFileSync(out, jsonl, { flag: "wx", mode: 0o600 });

  const prompts = rows.filter((row) => row.kind !== "reply").length;
  const where = out === "-" ? "" : ` to ${out}`;
  console.error(`Wrote ${prompts} prompts and ${rows.length - prompts} replies${where}.`);
};

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
