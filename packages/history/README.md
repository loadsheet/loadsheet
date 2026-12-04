# @loadsheet/history

Everything you wrote to your coding agents, and what each session last answered, as one JSONL file you can search, diff or hand to another agent.

```sh
npx @loadsheet/history --since 7d --out history.jsonl
```

It reads the Claude Code, Codex and Pi transcripts on this machine, the same ones [loadsheet](https://github.com/words-with-agents/loadsheet) counts. Each line is one row, oldest first:

```json
{
  "at": "2026-12-04T10:00:00.000Z",
  "harness": "claude-code",
  "project": "~/site",
  "thread": "3f9a…",
  "title": "Fix the footer",
  "kind": "prompt",
  "text": "check the footer links",
  "id": "…"
}
```

- `kind` is `prompt`, `command` (a `/name` or `!cmd` you typed) or `queued` for what you wrote, and `reply` for the last text the agent wrote in that session.
- `thread` is the session's hashed id, the same on every row of one thread. `title` is the T3 Code thread's title when T3 Code drove the session.
- `id` is stable across runs, so two exports can be joined without duplicates.
- Subagents' conversations, other agents' messages, notifications and lines a harness wrote itself (tool output, compactions) are left out.

## Options

| Flag      | Default   | What                                                        |
| --------- | --------- | ----------------------------------------------------------- |
| `--since` | `7d`      | How far back: `30d`, `12h`, or a date such as `2026-11-01`. |
| `--until` | now       | Where to stop, the same way.                                |
| `--out`   | see below | The file to write, or `-` for stdout.                       |

Without `--out`, it writes `history.jsonl` in a terminal and to stdout when piped, so `npx @loadsheet/history | jq` works.

It reads every transcript written in the span, so a long one can take minutes when your agents have written tens of gigabytes.

## Privacy

The file holds your prompts and your agents' replies in full. It is written only where you say, and nothing is sent anywhere. `loadsheet` itself never reads this text: this is a separate program, built on loadsheet's experimental `readMessages`. See [Privacy](https://loadsheet.dev/docs/guide/privacy).

From code, `readHistory({ place, since, until })` returns the same rows in memory.

MIT licensed.
