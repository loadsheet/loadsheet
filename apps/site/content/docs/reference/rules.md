---
title: Rules
description: The eighteen rules loadsheet runs, what each one checks, and the thresholds you can change.
navigation.order: 1
---

Each rule reads the sheets and returns findings. A finding's level says how strongly it asks for action: `cut` removes context that does nothing, `fix` keeps the item and changes it, and `info` changes nothing.

Change a threshold with `--rule <id>.<option>=<n>` or in the [config file](/docs/reference/config). Turn a rule off with `--rule <id>=off`.

| Rule                    | Level | Finds                                                                                                                                     | Options and defaults                   |
| ----------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- |
| `dead-skill`            | cut   | A skill listed for weeks and never invoked, by the model or by you.                                                                       | `minSessions` 20, `minDays` 14         |
| `dead-pack`             | cut   | A pack none of whose skills is used. One finding covers all its skills.                                                                   | `minSkills` 5                          |
| `invisible-skill`       | fix   | A skill listed without its description in most sessions, so the model cannot tell when to use it.                                         | `minSessions` 5, `bareShare` 0.5       |
| `manual-only`           | fix   | A skill the model may invoke, but only you do. Hiding it from the model keeps `/name` and saves its listing.                              | `minUserUses` 3                        |
| `expensive-description` | fix   | A skill whose listing entry is longer than it needs to be.                                                                                | `maxChars` 300                         |
| `duplicate`             | fix   | The same skill installed twice on one machine, from two sources or with two contents.                                                     | none                                   |
| `harness-mismatch`      | fix   | A skill installed only for harnesses you do not use.                                                                                      | `minSessions` 1                        |
| `drift`                 | fix   | The same skill with different contents on two machines. Fleet reports only.                                                               | none                                   |
| `heavy-instructions`    | info  | An instruction file longer than it should be. Every session that loads it pays for all of it.                                             | `maxChars` 12000                       |
| `heavy-memory`          | fix   | A project's `MEMORY.md` index over its line or character limit. Every session in that project loads it.                                   | `maxLines` 30, `maxChars` 4000         |
| `stale-memory`          | cut   | Memories that name a pull request, a branch or a date and have not changed in 30 days. The fix archives them; it never deletes one.       | `minFiles` 1                           |
| `idle-mcp`              | info  | An MCP server listed and never called.                                                                                                    | `minSessions` 20                       |
| `short-history`         | info  | Too little history to judge use. It becomes a fix when Claude Code's `cleanupPeriodDays` deletes what the window needs: the fix sets 365. | `minDays` 30                           |
| `cache-ttl`             | fix   | Claude Code kept its prompt cache 5 minutes on the last 3 days with 1M cache writes, per entrypoint.                                      | none                                   |
| `cache-off`             | fix   | No request read the prompt cache, over at least 10 sessions and 1M tokens sent.                                                           | none                                   |
| `heavy-skill`           | info  | A skill whose body is long and loaded often. Every load puts the whole body in context.                                                   | `maxChars` 6000, `minLoads` 20         |
| `oversized-subagent`    | fix   | A subagent type whose requests on one model send a large context on average. The fix moves an agent file you wrote to a smaller model.    | `maxContext` 100000, `minRequests` 500 |
| `pull-waiting`          | info  | Threads that pull request updates woke many times each, turns that run while nobody asked.                                                | `maxWakes` 8, `minThreads` 10          |

`minSessions` counts the sessions that listed the item. `minDays` counts days of history. For `harness-mismatch`, a harness with fewer than `minSessions` sessions in the window counts as unused.

## Prompt cache

Claude Code writes prompts to a cache that lives 5 minutes or 1 hour. `cache-ttl` reads main conversations' cache writes per UTC day and judges the last 3 days with at least 1M of them. When 5-minute writes make up at least half on all three days, the finding estimates potential reuse from 5-minute writes following a 5-to-60-minute pause between requests to the same model. This does not prove a cache hit or cost savings. When there is a reuse opportunity, the rule can suggest setting `promptCacheTtl` to `"1h"` in the active Claude Code `settings.json`, provided the scanner can safely name it. When `FORCE_PROMPT_CACHING_5M` set the lifetime, the fix also turns it off in the file's `env`. If the settings already ask for 1 hour, there is nothing to set. See Claude Code's [cache lifetime](https://code.claude.com/docs/en/prompt-caching#cache-lifetime) docs.

`cache-off` fires when a machine has at least 10 main sessions and 1M input and cache-write tokens, and no request read the cache. When a `DISABLE_PROMPT_CACHING` variable turned caching off, the fix sets it to `"0"` in the settings' `env`. Otherwise a gateway or proxy may drop the cache, and there is no setting to change.

## Project memory

Claude Code keeps an auto memory per project in `~/.claude/projects/<project>/memory/`: a `MEMORY.md` index that loads at the start of every session in that project, up to its first 200 lines or 25KB, and one file per memory that loads when a session reads it. Claude Code names the folder after the project's git repository root, so every worktree and subfolder of a repository shares one. loadsheet reads each folder that has a `MEMORY.md` and keeps only counts: the index's lines and size, the files in the folder (`archive/` left out), the latest change, and how many memories look stale. A memory's text and its file name never leave the scan. Names and paths write the part that spells your home directory as `~`, on Windows too; the agent prompt tells an agent how to open such a path. With `autoMemoryEnabled: false` or `CLAUDE_CODE_DISABLE_AUTO_MEMORY=1` in your user settings or environment, loadsheet reads no memory, and `CLAUDE_CODE_DISABLE_AUTO_MEMORY=0` turns it back on. With `autoMemoryDirectory` set, the memory lives somewhere loadsheet does not read, so it reads none. A project's own `.claude/settings.json` can also turn auto memory off; loadsheet does not read it, so it counts every index on disk.

`heavy-memory` asks you to shorten an index that holds memories instead of pointing to them. `stale-memory` judges each memory where it reads it: its text after the frontmatter names a pull request (`PR #12`, `pull/12`, `#123`), a branch by its prefix (`feat/…` and the like; the bare word is as often a standing instruction) or a date, and the file is unchanged for 30 days. Its fix is a command that moves those files into `archive/` beside them, where Claude Code no longer reads them, and a second fix to drop their lines from `MEMORY.md`. Codex's memories are an opt-in feature in a SQLite database, and no other harness keeps a memory folder, so these rules read Claude Code alone.

## Skills, subagents and pull requests

These three rules judge what [`loadsheet usage query`](/docs/reference#usage-query) measures, over the report's window.

`heavy-skill` counts a skill's loads, by the model and by you, and its body's characters after the frontmatter. A body over `maxChars` loaded at least `minLoads` times is reported, longest loaded first. What to cut is your call, so it has no fix.

`oversized-subagent` divides the input and cache tokens of a subagent type's requests on one model by their number, the mean context `subagent-cost` shows. A mean over `maxContext`, over at least `minRequests` requests, is reported once per type and model. When the type is an agent file you wrote, such as `~/.claude/agents/<name>.md`, the fix sets `model` in its frontmatter one size down: Opus to `sonnet`, Sonnet to `haiku`. A built-in type such as `general-purpose`, or one a plugin installs, has no file to change, so the finding only informs. Add `subagent:<type>` to `ignore` to leave a type out. Claude Code alone names a subagent's type.

`pull-waiting` counts the turns a pull request update started, as `wakes` does, and the threads they woke. More than `maxWakes` wakes per woken thread, over at least `minThreads` threads, is reported once per harness. Its evidence adds the tokens spent after a pull request's link, from the pull requests the store joined to a thread; a store names the thread of only some of them, so that number is never the threshold.

## When a rule does not run

A rule needs signals from the transcripts, such as which skills a session listed or which ones the model invoked. When a harness does not log one, the rule skips that harness, and the report lists it under "Rules not run" with the missing signal. A rule also skips a harness with too few sessions to judge.

A [skill pack](/docs/guide/packs) has no sessions, so only `expensive-description`, `duplicate` and `heavy-instructions` run on it.
