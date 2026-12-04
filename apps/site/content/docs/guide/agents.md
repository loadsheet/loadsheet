---
title: Coding agents
description: Paste one prompt into Claude Code, Codex or another agent so it reads your loadsheet Report and applies only the fixes you accept.
navigation.order: 7
---

loadsheet has no skill and no MCP server. Your agent runs the CLI and reads its JSON, so one prompt is all it needs. Copy it from the home page, or from [Apply fixes with your agent](/docs/guide/fixes#the-prompt), and paste it into Claude Code, Codex or OpenCode on the machine you want to clean up.

The agent runs `npx loadsheet --json`, shows you the findings ranked by the tokens each would save, and changes nothing until you accept a fix. Then it runs loadsheet again to check which findings are gone.

## What the agent reads

```sh
npx loadsheet --json
```

stdout holds the [Report](/docs/reference/schemas): one sheet per harness, and `findings`, each with its `evidence` and `fixes`. Exit code `0` means a report was printed, whatever it found. `1` means loadsheet could not read this machine, and `2` means a bad flag or config file. A first scan reads every transcript and can take a few minutes.

A reader should check that `schema` is `1` and skip any `rule` it does not know, because a newer loadsheet may add rules.

## Weigh before installing

An agent can weigh a skill pack before it installs it:

```sh
npx loadsheet https://github.com/mattpocock/skills --json
```

The Report then has `mode: "pack"`, with the tokens each skill would add to every session. See [Weigh a skill pack](/docs/guide/packs).

## Point AGENTS.md at it

```md [AGENTS.md]
## Context cost

Before adding a skill, an MCP server or an instruction file, run `npx loadsheet --json` and read `findings`. Never change a file loadsheet reports until I accept the fix.
```

## Ask a question

`npx loadsheet usage query` lists named queries over your scan cache, such as `spend-share` or `skill-weight`. An agent runs one by id and reads the answer with `--json`:

```sh
npx loadsheet usage query skill-weight --json
```

Nothing leaves your machine. See [Command line](/docs/reference#usage-query) for every query.
