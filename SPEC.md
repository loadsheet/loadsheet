# loadsheet spec

How the packages fit together: what each one owns, the data that moves between them, and which files change when you add a harness or a rule. `AGENTS.md` has the rules (privacy, where each package may run, releases). `DESIGN.md` has the web UI.

## The pipeline

A machine scan combines windowed transcript tallies with an independent inventory of installed items, plus usage history that the window does not cut. A harness that only inventories installed files can contribute to a Scan without any transcript facts. `buildReport` takes machine Scans and a resolved config.

```text
transcript line ──parse──▶ Fact ──fold──▶ Tally ──window──▶ Scan ──buildReport──▶ Report ──▶ text, JSON, web page
   (harnesses)            (kit)          (kit, cached)     (kit/node)    (core)           (core, loadsheet, ui)
                                                             ▲
installed files ──inventory──▶ Items ────────────────────────┘
```

| Type     | Defined in            | What it is                                                                                                                                                                                                               |
| -------- | --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Fact`   | `kit/src/index.ts`    | What one transcript line says: a session started, its first tokens, its context window, an item listed or used, and for usage a conversation started, a compaction or a request's tokens. Names, days and counters only. |
| `Tally`  | `kit/src/fold.ts`     | Facts summed, keyed by day. Folding is a sum, so the cache can store one Tally per transcript file and add them later.                                                                                                   |
| `Scan`   | `schema/src/types.ts` | One machine: per harness, its coverage, installed `Item`s and the `Cell` counters for the window, and the machine's `usage` on every day it has a record of. This is what a fleet machine sends over ssh.                |
| `Report` | `schema/src/types.ts` | One `Sheet` per harness (a `Line` per item, summed over machines), the `Finding`s the rules made, each with its `Fix`es, the rules that were `Skipped`, and `usage` summed over machines.                                |
| `Config` | `schema/src/types.ts` | The user's config file. `resolveConfig` fills in the defaults and returns a `ResolvedConfig`.                                                                                                                            |

`Scan`, `Report` and `Config` are the public contract, at schema version 1. `@loadsheet/schema` holds both the valibot schemas and the TypeScript types. The JSON Schemas in `schema/schema/*.json` are generated from them and served at `loadsheet.dev/schema/`. The prompt in `docs/agent-prompt.md` is written against the Report's fields, so a field change has to update it too.

A pack (a skills folder or repository, read without any sessions) skips transcript processing and the Scan. `Files` go into `harness.inventory`, and `packReport` turns the resulting `Item`s into a Report. Only the rules that need no usage data run on it.

### The usage dataset

Sessions, compactions and tokens per project, turns, activity by hour, tool calls, skill invocations per project and rate limits, as counters with no per-session record. It follows the same path as the rest:

- **Facts.** `usage-session` (a conversation started: a session's main one, or one subagent's), `compaction` (`manual`, and `first` for the conversation's first) and `usage-tokens` (one request, or several summed, with its model and its input, output, reasoning, cache read and cache write tokens, the write split into 5-minute, 1-hour and `cacheRewrite`, and `unsplit` for a total a store keeps with no split). Each carries its `via`, `thread` (`main` or `subagent`) and `project`; a `usage-tokens` fact also carries `threadId`, a hash of its thread's id (`threadHash`; a subagent's is its parent's) when the source knows it. Sessions and compactions count on the UTC day the conversation started, tokens on the UTC day of the request. A `usage-tokens` fact whose time is known also carries `activeSeconds`: the seconds since the same conversation's previous request when that gap is at most 300 (`activeGap`, `ACTIVE_GAP_SECONDS`), else 0, so a conversation's active time is the sum of its short gaps. The token cells sum it.
  - `usage-turn` (a turn started, `interrupted`, `timed` with its `durationMs`, its `toolCalls` and whether it started a subagent) carries the same keys and counts on the UTC day the turn started. A Codex turn is a task, from `task_started` to `task_complete` or `turn_aborted`. A Claude Code turn starts at a prompt the user wrote and runs to its last line before a notification, a peer's message or a built-in command; an interrupt marker stops it. T3 Code's store gives turns from its provider turns' start, end and status.
  - `usage-hour` (`requests` and `turns` in a UTC hour), `usage-tool` (`calls` by tool: a recognized built-in tool's name, `mcp:<server>` for a server named in harness metadata, `other` for unverified labels or names outside `[A-Za-z0-9_.:-]{1,64}`) and `usage-limit` carry no `via` or `project`. `unattributedMcp` counts the subset of Claude Code calls whose MCP server could not be verified, without recording its name.
  - `usage-skill` (`calls` of one `skill:<name>` item) carries the same keys as `usage-turn` and counts on the day its `used` Fact does, the session's start. Claude Code and Codex push one beside each `used` Fact of a skill, by the model or the user; session stores have none.
  - `usage-title` names a thread by its hashed `threadId`: Claude Code's `custom-title` line (`/rename`), else its `ai-title`; Codex's state database `threads.name` (store `codex-state-titles`); T3 Code's thread title (store `statev2.sqlite-titles`). `threadTitle` collapses whitespace and cuts it to 120 characters. The last title read wins, so a store's beats a transcript's.
  - Activity: a `usage-tokens` fact with `threadId` also carries `at`, its time in whole epoch seconds, and a subagent's carries `agent`, a hash of the subagent's own id (Claude Code's `agentId`, a spawned Codex session's id). `usage-agent` names that subagent's type: the `agentType` of Claude Code's Agent result, else the `subagent_type` its call asked for; a spawned Codex session's `agent_role`. A type is a name (`[A-Za-z0-9][A-Za-z0-9_.:-]{0,63}`); the call's description and prompt are never read.
  - `usage-limit` is the one gauge: per rate-limit window (`windowMinutes`), the `usedPercent` read `at` a time (epoch seconds with millisecond precision) and its `resetsAt` (whole epoch seconds), plus `reached`, counted once each time the limit starts holding. The later reading wins, the peak is kept and reaches add up (`mergeUsageLimit` in schema). Codex gives readings for each window of its default quota bucket; Claude Code only `reached`, from its 429 retries and failed replies, under `windowMinutes` 0. Plan type and credits are never read.
  - `usage-pull` is a pull request an agent opened, on the UTC day it opened, with its `via`, `project` (always `owner/repo`), `model` and `state` (`open`, `merged`, `closed`). An open one is `stale` when nothing confirmed it in the last 7 days. A merged one carries `mergeSeconds`, from open to merge. When GitHub was asked about it, it carries `commits` and `commitsAfterOpen`, the commits authored after it opened. The cells count `pulls`, each state, `stale`, `mergeSeconds`, `mergedIn1h`, `mergedIn1d`, `checked` and `checkedMerged` (pull requests with commits known, and those of them merged), `commits`, `commitsAfterOpen`, and `oneShot`: merged with no commit after it opened.
- **Tally.** `foldFacts` sums them into the Tally's optional `usage` part, which the cache stores with the rest (cache layout 15), with each thread's requests and tokens a day and its title, and the skill calls with the days each harness listed a skill, and its activity: per thread, via, subagent, project and model, runs of requests at most 300 seconds apart (`RUN_GAP_SECONDS`, `joinRuns`) as `[first, last, requests]`. A parser's state carries what resuming a file needs: a hash of the last message id, the minute and model of the last request, whether it compacted, and Codex's last cumulative totals. Claude Code subagent tool counts can use verified MCP names from their parent transcript; the cache invalidates those counts when the set of verified names changes. No unhashed session id or absolute home path.
- **Scan.** `Scan.usage` holds `sessions` cells keyed by day, harness, via, project and thread, and `tokens` cells keyed by the same and the model. The optional `turns`, `hours`, `tools`, `skills`, `limits` and `pulls` cells follow their Facts' keys, with the harness added; `skills` is what a harness → project → skill view reads. `threads` cells are keyed by day, harness, via, project and the hashed thread id; `titles` keeps only the titles of threads it counts. `activity` keeps the runs that end in the 3 days before the scan (`ACTIVITY_SECONDS`, `recentActivity`), and `agents` the types of the subagents left in it. Session stores (`stores.ts`) add their usage here, with no SessionCell.
- **Report.** `buildReport` sums the machines' usage into `Report.usage`, filtered by `--harness`, `--via` and `--exclude-via` as the sheets are; cells without a `via` are filtered by harness and window only. Activity runs are filtered the same way, each on the UTC day it ended, and only the titles and subagent types of what is left stay. It keeps the cells of the 500 heaviest threads (`REPORT_THREADS`), and the titles of those and of every thread in `activity`, whose runs it joins across Scans. `shareableReport` drops it whole, titles included.

Usage has no window of its own. The window (`config.window`, `--days`) bounds the sheets, the rules and `Scan.window`; usage keeps every day the machine still has a record of. `scanMachine` lists transcript files from the epoch for usage, and only those changed in the window feed the Cells. `loadsheet usage --days <n>` sets `config.usageWindow`, which bounds the usage both in the Scan (`ScanMachineOptions.usageDays`) and in the Report. Fleet scans keep their argv, so a remote machine sends every day. The rules read usage through `sheet.usageOn`, inside the window only. A view says the days usage spans from its cells (`usageRange`), not from the window.

`unsplit` counts tokens a source keeps as one total, with no input, output or cache split. It is in no other counter and counts no request; totals add it, and the prompt-cache rules and figures leave it out.

#### Backfill

A harness's transcripts get deleted (Claude Code deletes them after `cleanupPeriodDays`), while other local stores keep a record of the same sessions. A `SqliteStore` that `supplies` a harness fills in that harness's sessions whose transcripts are gone:

- Claude Code: for missing transcripts, tokens and hourly requests come from T3 Code's usage cache (`~/.t3/userdata/usage-scan-cache-v<N>.json`, read by `t3-scan-cache.ts` as a store `input`), else T3 Code's turns in `statev2.sqlite`. Turn activity comes from SQLite even when the cache supplies the requests. Store name `statev2.sqlite`. Via `t3-code` when T3 knows the session, else `unknown`.
- Codex: T3 Code's usage cache supplies tokens. Codex's state database (`$CODEX_HOME/state_N.sqlite`, the highest `N`, `codex-state.ts`) supplies the session count and metadata, not tokens: its snapshot can include inherited history or a context limit. Via is the thread's originator; a spawned thread or one with `thread_source` `subagent` is a subagent's.

A session counts once. The precedence is a successfully read native transcript (including a valid scan-cache hit), then T3's usage cache, then T3's turns or Codex's state database. T3's usage cache works even without either database, with unknown metadata where needed. kit binds `$native` to the session ids (`MachineReader.sessionId`) of the native transcripts successfully read; the store and T3's cache skip usage those transcripts already count. The ids stay in memory and in the query, never in a Scan or the cache. A store backfills a harness only when this scan attempted to scan its transcripts.

#### Session drivers

A tool that drives other harnesses' sessions, such as Paseo, is a `SessionDriver` (`ScanMachineOptions.drivers`): kit reads `.json` records `depth` folders below its root, of any age, and its `read` gives the harness that ran the session, the harness's ids for it, the driver's via, and Facts. With `includeRoot`, kit also reads legacy files directly under the root, preferring the nested file with the same name. A transcript whose `MachineReader.sessionId` is one of the ids, or starts with one and a `/` (a Claude Code subagent), counts under the driver's via; so does a row of a `SqliteStore` with `driven`, which kit binds `$driven` to as a JSON array of `{ "id", "via" }`. OpenCode matches the session and its descendants; Codex matches the thread even when state backfills a missing rollout. The cache keeps each transcript's own via: the driver's is applied when the tallies are summed (`relabelTally`), so adding or removing a record changes the via on the next scan with no file read again and the counts unchanged. A record's Facts count only for a harness no machine reader in the scan reads transcripts or stores of, which would count the session itself. The ids stay in memory, as `$native`'s do. A driver's `input`, such as its config, is a JSON file read once per scan as a store's input is, and its value goes to every record's `read`. A driver whose root exists and cannot be listed is unread on a Coverage row of its own; a record it cannot parse is left out.

What a store added goes to the harness's `Coverage.backfill`: the store's name, the first and last day it added usage on, and the conversations it added. A supplying store that exists and can't be read goes to `unread` on the harness it supplies too, since that harness's usage is then incomplete. `short-history` ignores days only a store filled in.

#### Pull requests

T3 Code links each thread to the pull requests its agent opened or pushed to (`pullRequests` in a thread's payload, with a snapshot of the state GitHub last gave T3). `t3-pulls.ts` is a second unowned store on the same database, also named `statev2.sqlite`:

- A pull request counts once, by host, repository and number, under the thread that linked it first, with the provider and model of that thread's last run started by the time it was linked (`orchestration_v2_projection_runs`), since a thread's own model is whatever it was switched to last, a queued run hasn't run, and T3 doesn't record which run linked it. With no run started by then, a thread imported from T3's first version takes the model its `thread.created` event in `orchestration_events` names, as its runs since came later; a thread with no runs, a provider's subagent, keeps the model it started with; any other is unknown. Its state is the latest snapshot's. Only those whose latest author is the database's most common author count, and none first linked by hand (`source: "manual"`, an open pull request pasted into a thread) or first linked after it merged or closed: those are reviews, not pull requests the agent opened. The author's login is compared inside SQLite and never read out. Titles, branches and thread ids aren't read either.
- `loadsheet usage --github` asks GitHub through `gh api graphql` about the github.com pull requests the store counts (`PULL_KEYS_QUERY`): 40 per query, 4 queries at once, reading state, dates and the last 40 commits' authored dates, then 100 at a time further back for a pull request with more. GitHub lists at most 250 commits of a pull request, so when the dated commits still fall short of its count, or one has no date, it is kept with its state and dates but no `commits` or `after`, and counts as not checked. It always asks github.com (`--hostname github.com`), whatever host gh is set up for. Only `owner/repo#number` goes to GitHub. The answers go to `github-pulls.json` in loadsheet's cache folder (`$XDG_CACHE_HOME/loadsheet`, else `~/.cache/loadsheet`), written 0600. A pull request is asked about again when it was still open over an hour ago, or not found over a week ago. A pull request is kept as not found only when GitHub says so (a `NOT_FOUND` error for it, or a null with no error); one whose answer failed some other way, or whose commits it could not all read, isn't kept and is asked about again next time. It stops at the rate limit, even one reported beside data, and keeps what it was told. The file says `complete: 2`; reading one without it drops the pull requests whose counts could have been cut short (over 40 commits without `complete`, over 250 with `complete: true`), so they're asked about again. The store reads the file as its `$github` input, materialized so SQLite indexes it. GitHub gives the opening time and the commits; the state is GitHub's or the snapshot's, whichever was read last (`checkedAt` against `syncedAt`). When the snapshot is newer and says something else, GitHub's commits are older than that state and are dropped, so the pull request counts as unchecked until GitHub is asked again. The store applies the file's cutoffs too: commit counts over 40 in a file with no `complete`, or over 250 with `complete: true`, may be cut off and are dropped, keeping state and dates. A pull request GitHub says was opened before the second the thread that linked it started doesn't count, as an agent took it over rather than opened it. An open one is stale when neither T3 nor GitHub has read it in 7 days. GitHub not finding one isn't a reading: it keeps T3's state and staleness. Without `--github`, nothing is sent and the commit columns stay empty.

A parser writes the project as the transcript has it: the cwd as a Files key (`~/…` under the home, absolute elsewhere), or `owner/repo` when the transcript names its repository (Codex's `git.repository_url`). `scanMachine` resolves the keys of sessions, tokens, turns and skills once, at Scan time, through `kit/node/projects.ts`: the git remote of the folder or its nearest ancestor, then the harness's `ProjectHint`s for folders that no longer exist (Claude Code's `githubRepoPaths` in `~/.claude.json`, longest prefix), then a deleted worktree's repository, else the key itself, with worktree and scratch folders folded to their parent. `orgOf` (schema) names a project's organisation: the owner of `owner/repo`, else the first folder of the key. `loadsheet usage` counts every project that is not a repository under one "no repository" row.

`MachineReader.settings?(files, place)` returns a harness's `Settings`: derived values such as the prompt cache's lifetime and the knob that set it, whether caching is off, how many days transcripts are kept, and the auto-compact limit. Never a setting's text or a variable's value. They go to `Coverage.settings`. A store that exists and can't be read goes to `Coverage.unread`.

## Packages

```mermaid
graph TD
  schema["@loadsheet/schema"]
  kit["@loadsheet/kit"]
  harnesses["@loadsheet/harnesses"]
  core["@loadsheet/core"]
  fleet["@loadsheet/fleet"]
  cli["loadsheet (CLI)"]
  resolve["@loadsheet/resolve"]
  mcp["@loadsheet/mcp"]
  ui["@loadsheet/ui"]
  page["apps/page"]
  site["apps/site"]
  fleetrc["fleetrc (bin)"]

  kit --> schema
  harnesses --> kit
  harnesses --> schema
  core --> schema
  cli --> core
  cli --> harnesses
  cli --> kit
  cli --> fleet
  cli --> mcp
  cli --> schema
  cli -. bundles the build of .-> page
  resolve --> core
  resolve --> harnesses
  resolve --> kit
  resolve --> schema
  ui --> core
  ui --> schema
  page --> ui
  site --> ui
  site --> resolve
  site --> mcp
  site --> schema
  fleetrc --> fleet
```

`core` never imports `kit` or `harnesses`, so the rules depend only on schema types. `fleet` and `mcp` import nothing from loadsheet.

### `@loadsheet/schema` (`packages/schema`)

- Owns the public types and their validation. `parseScan`, `parseReport` and `parseConfig` throw a `SchemaError` that lists each issue with its JSON path.
- `RULES` and `SIGNALS` list every rule id and every signal. The default rule thresholds live in `DEFAULT_RULES` in `src/index.ts`.
- `shareableReport` drops descriptions, `usage`, coverage `backfill`, and custom settings paths and their exact edits before a Report goes into a share link.
- `orgOf` names the organisation of a usage project, for core and the web alike.

### `@loadsheet/kit` (`packages/kit`)

Two entries:

- `.` is the contract a harness adapter is written against: `Files`, `Fact`, `TranscriptFormat`, `SessionStore` (a `SqliteStore` or a `FolderStore` of per-session JSON files that turns rows into usage Facts), `SessionDriver`, `MachineReader`, `Harness` and `defineHarness`. It also holds `fold.ts`, which turns Facts into a Tally, Tallies into a Scan, and merges Scans and Items.
- `./node` touches the disk:
  - `scanMachine` (`scan.ts`) runs a full machine scan: it finds transcript files changed in the window and reads them through the cache. Usage reads every listed file, those older than the window too. It also runs each harness's session stores, and the unowned ones in `ScanMachineOptions.stores`, and adds their usage to the Scan without sessions (see [Backfill](#backfill)). Before it plans the transcripts it reads the `drivers`' records (see [Session drivers](#session-drivers)).
  - `stores.ts` (`readStore`) reads a store: SQLite through a dynamic `node:sqlite` import, opened read-only so no file appears beside the database, with one SELECT bound to the usage window's start (the epoch unless `usageDays` is set), or a folder of session files changed since then. A SQLite store's `inputs` are JSON files kit parses and hands to the store's pure `read`, whose result it binds as a parameter; a missing or unparsable one binds `[]`. Nothing is cached. A store that exists but cannot be read goes to the coverage's `unread`.
  - `projects.ts` resolves each usage project to `owner/repo` when the Scan is built (see [The usage dataset](#the-usage-dataset)). It reads git metadata and folder listings, and never the home's own `.git`.
  - `cache.ts` stores a cursor and a Tally per transcript file, keyed by a salted hash. The CLI can also cache a text report's page (`page.ts`) or refresh its GitHub cache (`github.ts`).
  - `reader.ts` streams JSONL lines (ported from t3code). A format's `skip` drops a line from its raw bytes, before it is decoded, when `parse` would get nothing from it. `workers.ts` runs the reads on worker threads, largest file first, once there are enough bytes to be worth it, with more threads as the bytes grow.
  - `files.ts` (`dirFiles`) and `github.ts` (`githubFiles`, from a tarball) produce `Files` for packs.
  - `reach.ts` works out what removing an Item would also remove, by walking inodes. Fixes use this to avoid deleting a folder that another Item needs.

### `@loadsheet/harnesses` (`packages/harnesses`)

One adapter per coding agent, listed in `harnesses` in `src/index.ts`. An adapter is a `Harness`: its `signals` grades, `inventory(files)` for packs, and an optional `machine` reader.

- `claude-code` and `codex` read transcripts. Each has a `*-transcripts.ts` file with its `TranscriptFormat`, and a listing file that knows how the harness turns an entry into characters in the context. Both emit usage Facts: Claude Code dedups a message id against the line before it in the same file and counts each subagent file as its own conversation; Codex takes the deltas of its cumulative totals and skips a fork's copied history. Codex also reads its state database (`codex-state.ts`) for threads whose rollouts are gone. Their machine readers also return `settings` (`settings.json` and the environment; `config.toml`), and Claude Code's returns `projects` hints.
- `copilot` reads the Copilot CLI's `session-state/<id>/events.jsonl` (`copilot-transcripts.ts`): each model call's `session.usage_record`, the skill listing in its system prompt and `skill.invoked`. `copilot-chat` reads VS Code's chat session logs (`copilot-chat-transcripts.ts`), an operation log of the session's requests: turns, tool calls and output tokens, and input only when a request saved whole-turn totals.
- `grok` and `opencode` read usage from session stores (`grok-sessions.ts`, a folder per session; `opencode-db.ts`, SQLite). `t3-code.ts` reads T3 Code's database for the providers no other adapter reads, and fills in Claude Code sessions whose transcripts are gone from T3's usage cache (`t3-scan-cache.ts`), else from its turns; `loadsheet` passes it to `scanMachine` as an unowned store (`sessionStores`), with `t3-pulls.ts` for the pull requests its agents opened. Helpers for all three are in `store-facts.ts`.
- `paseo.ts` is Paseo's `SessionDriver` (`sessionDrivers`): its records, `$PASEO_HOME/agents/<project>/<id>.json` (`~/.paseo` by default, a relative `PASEO_HOME` under the working directory), name each agent's provider and its session ids (`persistence.sessionId`, `persistence.nativeHandle`, `runtimeInfo.sessionId`), so the Claude Code, Codex and OpenCode sessions Paseo drove count under via `paseo`. A custom provider runs on the one its `extends` chain in `$PASEO_HOME/config.json` ends at (`agents.providers.<id>.extends`, cycles stopped as Paseo stops them): one ending at `claude`, `codex` or `opencode` is that harness; an ACP agent keeps its own id. Paseo keeps no tokens, so for a provider loadsheet reads no usage of, such as Copilot or Pi, a record counts one `usage-session` on the day it was created, in its cwd's project. Its title, labels and prompts are never read.
- `pi`, `cursor`, `gemini` and `kiro` only read what is installed (`NO_USAGE` grades, helpers in `inventory.ts`). Their sheets, and grok's and opencode's, have no sessions.
- `managed.ts` reads fleetrc's manifest and the skills CLI's lock to tell who installed a skill folder. It only reads files and never runs either tool.
- `pack.ts` (`packInventory`) finds every `SKILL.md`, plus a plugin's commands and agents, in a pack.

Adapters work on the `Files` and `Place` kit gives them, and never read the disk themselves.

Where each agent keeps its config folder, instruction files, subagents, commands, skills, MCP servers and hooks is one table, `agentLocations(agent, place)` in `locations.ts`: adapters read their paths from it, and fleetrc's writers import it from `@loadsheet/harnesses/locations`, a chunk with no adapter code.

For a custom Windows `Place` whose home and working directory use forward-slash UNC paths (such as `//server/share`), set `pathStyle: "win32"` to distinguish them from POSIX paths with two leading slashes. Local scans and fleetrc supply their native path style.

### `@loadsheet/core` (`packages/core`)

- `buildReport` (`report.ts`) takes one Scan per machine and the resolved config. It filters by harness and entrypoint, sums lines over machines, and runs the rules. The `ignore` list filters the lines the rules see, not the lines or costs in the Report.
- `packReport` (`pack.ts`) does the same for a pack, with `NO_SIGNALS`.
- `engine.ts` (`runRules`) runs each enabled rule on the sheets that can answer it. A sheet without a required signal is skipped as `missing-signal`, and one with too little history as `not-enough-data`. It also drops a fix that a cut finding already covers.
- `rules/` has one file per rule. A rule declares the signals it needs and returns findings. `cache-ttl` and `cache-off` read a machine's usage and settings through `sheet.usageOn` and `sheet.settingsOn`; `prompt-cache.ts` turns usage into the cache's lifetime day by day, for the rule and for the views. `short-history` also offers a fix when Claude Code's `cleanupPeriodDays` deletes transcripts the window needs.
- `fixes.ts` writes the commands and settings edits for each harness and installer. loadsheet itself never runs them.
- `summary.ts` writes the default terminal output (the context bar per harness, and the item-by-item breakdown for `loadsheet <harness>`). `text.ts` writes `--full`. `usage-view.ts` (`renderUsage`) writes `loadsheet usage`: totals per harness, organisations and the top projects by share of tokens, pull requests by model (opened, merged, merged in a day, follow-up commits and the one-shot rate, from `pulls.ts`), each harness's settings, and the findings about usage. `setup.ts` holds the token figures that both the text and the web page show.

### `loadsheet` (`packages/loadsheet`)

The npm bin. `cli.ts` routes to one of four places:

- `fleet …` goes to `@loadsheet/fleet`'s `run`.
- `mcp …` goes to `mcp.ts`. It reads a server over Streamable HTTP with `fetchMcpToolList` (100 pages, since no Worker budget applies) or a `tools/list` JSON file, and prints `mcpReport` as text or `--json`. `--header` values are sent and never printed, and output names only the endpoint's origin. `--login` (`mcp-login.ts`) reads without a token first; on a 401, or a 403 with a Bearer challenge, it signs in through `oauth.ts` with a callback server on 127.0.0.1 (port 33418 with `cli-client.json`, else an ephemeral port with dynamic registration when offered), prints the sign-in URL to stderr, and keeps the access token in memory for the one read. It exits 1 on an error or more warnings than `--max-warnings`, 2 on a usage error and 3 when the server can't be read.
- `build`, `--ui` and `wrapped` go to `ui.ts`. It inlines the Report into the `apps/page` build (copied into `dist/web` by `scripts/copy-web.ts`) and writes it to a folder or serves it on 127.0.0.1; `wrapped` serves it and prints the `#/wrapped` address. The local server answers `GET /skill-files.json` from `skill-files.ts`, reading file contents from disk on every request. Without a query, `readSkillMains` sends the SKILL.md (or single file) of each skill listed in the Report and discovered by the local inventory, keyed by its Line `path`. With `?path=`, `readSkillFolder` sends the files for one such skill; other paths, including fleet-only skills, get 404. It skips hidden names and `node_modules`, follows a link only inside the folder, sends no text for a binary file or one over 256 KiB, and stops at 200 files a folder and 32 MiB an answer. A request from another site (`Sec-Fetch-Site` other than `same-origin` or `none`) gets 403. `build` writes no such file.
- A text report (unless `--json`, `--scan`, `--full` or `--no-cache`) writes that same single HTML file as a private snapshot under `reports/` in the cache folder (`page.ts`), retaining the ten newest. It ends with a box that links to the snapshot, whose embedded starting route opens the view the text showed, even without a fragment. With the page linked, the default overview shows one line and a savings estimate per harness where supported, points decision-only findings to the harness breakdown, and prints a prompt to read the snapshot's JSON and preview and verify exact fixes before applying only those the person accepts. The box writes the path with `~`; on a terminal the path is an OSC 8 link to the file's URL, so piped text never holds the absolute home path.
- Everything else goes to `main.ts`, which parses flags and config. It then either scans and builds a Report, prints `--scan`, or weighs a pack. `usage`, as the first word, prints the same Report through `renderUsage`; `--json` and `--scan` print what they always do. `--github` first refreshes the GitHub cache (`github.ts`).

`scan-worker.ts` is the worker module `scanMachine` starts. `fleet.ts` (`fleetScans`) checks the Scans other machines send back and strips any key the schema doesn't name. A host that fails becomes one of the fixed `Unread` phrases.

`main.ts` (`askFleet`) builds the remote scan command: `npx -y loadsheet@<version>` by default, or the nonempty `LOADSHEET_FLEET_COMMAND` override, followed by `--scan --days <window>` and `--no-cache` if requested. The hosts come from `--fleet <a,b>` or `--fleet=<a,b>`, which `takeFleetList` takes out of argv before `parseArgs` (whose boolean `--fleet` has no value) and checks with `fleetEntryProblem`, else from fleetrc's `hosts.json` (`recordedHosts(standardPlaces("fleetrc"))`). For those it calls `resolveHosts` and `runOnHosts` from `@loadsheet/fleet/hosts`; with neither, it passes the argument list to `runOnFleet`, which reads the manifest fleetrc's config names.

### `@loadsheet/fleet` and `fleetrc`

fleetrc's whole CLI: manifests, sources, sync, agent hooks, timers and running commands over ssh. loadsheet uses the root's `runOnFleet`, which runs the caller's argument list over SSH on every other host of the manifest's fleet, and `run`, which backs `loadsheet fleet`, plus the `/hosts` entry below. `packages/fleetrc` is the private package that ships the `fleetrc` bin and `schema.json`.

The read/write primitives fleetrc is built on sit in `src/io/` and ship as `@loadsheet/fleet/io`: files and trees, config, JSON and TOML edits, links, locks, git and npm fetches, archives. They take a frozen `Places` (`program`, `state`, `config`, optionally `formerProgram`) as their first argument instead of reading fleetrc's folders; `standardPlaces(program)` resolves them from the environment, and fleetrc passes `places()` from `src/paths.ts`. The top-level modules import io only through `src/io/index.ts`; a build plugin (`scripts/barrel-imports.ts`) splits those imports per module so the session hook loads only what it uses.

Two more core folders build on io the same way, each with its barrel and entry:

- `src/definitions/` (`@loadsheet/fleet/definitions`) parses MCP server and hook definition files and translates them per agent: `parseMcpFile`, `mcpEntries`, `parseHookFile`, `codexHooksWith` and the Claude plugin and Grok hook file builders. Names that held fleetrc's name are functions of `Places`.
- `src/hosts/` (`@loadsheet/fleet/hosts`) checks fleet entries (`hostProblem`, `tagProblem`, `fleetEntryProblem`), asks Tailscale (`tailscaleStatus`, `tailnet`), resolves entries to targets (`resolveHosts`, `notInFleet`) and runs a command on them over ssh (`runOnHosts`, `shCommand`). `resolveHosts` takes the command the run will hand ssh and the peers an earlier run kept, so fleetrc's `resolveFleet` passes its remote script and its `fleet.json` cache. `recordHosts` keeps a fleet's entries in `<state>/hosts.json` as `{"version": 1, "hosts": [...]}`, written whole; `recordedHosts` reads it back, or undefined when it is absent or not that shape. fleetrc records its fleet after every sync that is not a dry run and after `fleet add` or `fleet init` adds a host, so another program, such as loadsheet, can run on the fleet without reading the manifest.

### `@loadsheet/resolve` (`packages/resolve`)

Weighs a GitHub skills source for loadsheet.dev. `parsePackSource` supports GitHub source forms from `skills add`, not local paths or other hosts. `resolvePack` downloads the GitHub tarball through `githubFiles`, builds `memoryFiles`, then runs `skills.resolveSource` on a temporary local copy to discover which skills to weigh. It inventories those skills with the Claude Code adapter and calls `packReport`. `test/parity.test.ts` checks discovery against the skills CLI.

### `@loadsheet/mcp` (`packages/mcp`)

Checks an MCP server's `tools/list` against what each MCP client does with it. loadsheet.dev's `/mcp` and `loadsheet mcp` both report through it. Its version moves in lockstep with the public packages.

- `checkMcpToolList(list, options)` (`tool-list.ts`) returns one `McpDiagnostic` per Diagnostic Code and tool: `{ code, ruleId, severity, confidence, tool?, clients, message, fix, brief, findings }`. It covers MCP0001 to MCP0003 and MCP0005 to MCP0010. MCP0004 needs the server's source, so nothing here reports it. Its grouping and suppression rules: MCP0010 hides `/annotations` findings, ChatGPT's hint finding folds into MCP0002, and a rename of a tool in `definedTools` that MCP0003 covers is dropped.
- `mcpReport(list, { clients?, url? })` (`report.ts`) wraps `checkMcpToolList` with the server's `initialize` info, the tool count, the clients checked and a client-by-tool matrix of statuses and codes. It is what `POST /api/mcp` answers and `loadsheet mcp --json` prints. `mcpDocsUrl(code)` is the code's anchor on `loadsheet.dev/docs/reference/mcp`.
- `@loadsheet/mcp/fixtures` (`fixtures.ts`) holds `mcpFixtures`, one per client rule: the failing and passing cases the rule tests use, and the server loadsheet.dev serves for it, `probe_control` beside a probe with the problem. `test/fixtures-served.test.ts` checks that each served fixture trips only its rule.
- `checkMcpClientLimits` (`check.ts`) returns the raw per-client `McpFinding`s, which come from the rules in `clients/`, one file per client. Each rule cites its source. `checkMcpToolResult` checks one `tools/call` result.
- `mcpObservations` (`observations.ts`) records what real clients did with each rule's fixture: the rule, the client's variant when it has several (`MCP_CLIENT_VARIANTS`), version, date, `confirmed` or `not-reproduced`, a note and an evidence excerpt. A rule that holds in one variant sets `variant`, and only observations in that variant count for it. Each `McpFinding` has `evidence: "observed"` with `observed: { version, date, variant? }` when a confirmed observation counts for its rule, else `evidence: "documented"`. `test/observations.test.ts` fails when an error rule has an observation that didn't reproduce it.
- `fetchMcpToolList` (`fetch.ts`) reads `initialize` and every `tools/list` page over Streamable HTTP. It never follows redirects. A failure throws `McpFetchError` with a `reason` and, for an HTTP answer, its `status` (and a 401's or 403's `wwwAuthenticate`). `maxPages` (40), `deadline`, `maxBytes` and the per-request `timeout` bound a read to fit one Worker request's 50 subrequests.
- `oauth.ts` signs in to a server that answers 401, on `fetch` and Web Crypto alone: `discoverMcpAuthorization` reads its resource and authorization server metadata, `beginMcpAuthorization` registers (a client metadata URL, else dynamic registration) and returns the PKCE S256 authorization URL with a JSON `pending`, and `finishMcpAuthorization` checks the callback's state, issuer and age and exchanges the code for an access token. Each request has its own `timeout` (10 s by default) and reads at most 256 KiB. Failures throw `McpAuthError` with a `code` (`network` when the network or CORS blocked a request, `timeout` when a request got no complete answer in time), and no message holds a token, code or verifier. The callback's state is checked before its `error`.
- It runs in Workers, which forbid `new Function`, so `src/generated/` holds Ajv's meta-schema validators compiled ahead of time with the one Ajv helper inlined. After updating ajv, run `pnpm --filter @loadsheet/mcp generate`. `test/generated.test.ts` fails when the files are stale. The package has no runtime dependencies.
- `test/doctor-parity.test.ts` compares `checkMcpToolList` with what Doctor reported for `test/fixtures/` (`doctor-expected.json`). `test/workerd.test.ts` runs the built package in workerd without `nodejs_compat` and compares the result with Node's.

### `@loadsheet/ui` (`packages/ui`)

The Vue views (`Landing`, `ReportShell`, `Report`, `Fixes`, `Pack`) and their components. `createLoadsheet()` (`lib/state.ts`) holds the Report on screen and provides it to the views. `lib/share.ts` packs a Report into the URL fragment. Views link by route name (`home`, `report`, `fixes`, `pack`), so each host registers routes under those names. `Mcp` is the MCP check: it emits `check` with a URL and renders the `url`, `pending`, `result` and `error` its host passes back (`lib/mcp.ts` reads the answer). Only a host that serves `POST /api/mcp` registers it, as `mcp`, and the site header links to it only when that route exists. `Usage` (route `usage`, `/report/usage`) shows `Report.usage` by organisation and project, then its heaviest threads by title, and the pull requests agents opened by model. A shared Report has no usage, so the view says it stays on the user's machines. `MySkills` (route `my-skills`, `/report/skills`) lists the current harness's installed skills in the skill pack table to search, filter and sort; a row opens to `components/SkillFiles.vue`, the pack page's file browser, which takes a `FileSource` (`lib/skills.ts`): `packSource` fetches a pack's files from GitHub, and `folderSource` (`lib/folders.ts`) gives a skill's folder whose texts came with it. `lib/folders.ts` fetches the SKILL.md index from `skill-files.json` once, for search, and a skill's folder each time its row opens; a page `loadsheet --ui` did not serve has none, and the page then says how to read the files.

### Apps

- `apps/page` is the single static HTML file. `src/main.ts` reads the inlined Report or a share code from the hash, then mounts the views on a hash router (`src/routes.ts`).
- `apps/site` is loadsheet.dev on Nuxt and ViteHub. `app/pages` mounts the same views on path routes. `server/api/resolve.get.ts` is `GET /api/resolve?source=…`, rate-limited, calling `resolvePack`; an https source off GitHub gets `data.see: "/mcp"`. `server/api/mcp.post.ts` is `POST /api/mcp` with `{ url }` or `{ toolList }`: it reads a public https MCP server (no IP literals, private names, other ports or redirects; 15 s, 4 MiB, 40 pages) or a pasted tools/list, and answers `mcpReport`. A 401 or 403 answers `auth-required` with the server's `status`, `oauth` (a Bearer challenge or a headerless 401; the Worker fetches no OAuth metadata) and the `npx loadsheet mcp` command to run locally: `--login` with `oauth`, else `--header "Authorization: Bearer $TOKEN"`. When `oauth` is true, the response also supplies the manual token command for use when discovery is inconclusive or the callback fails issuer validation. With `oauth`, the page signs in from the visitor's browser (`app/utils/mcpSignIn.ts`, loaded only then): it probes the server and its authorization server itself, keeps only the pending sign-in in sessionStorage, takes the code off `/mcp?code=…&state=…` before the exchange, and reads and checks the server in the tab with the token, so neither the token, the URL nor the tool list of that read reaches `/api/mcp`. `public/oauth/web-client.json` and `cli-client.json` are the client ID metadata documents; the page sends its URL only from https://loadsheet.dev and registers dynamically elsewhere. `server/api/mcp/event.post.ts` takes `{ event }` from `oauth-ready`, `oauth-blocked`, `oauth-done` and `oauth-failed` and counts it in `mcp_counters`, nothing else. `app/pages/mcp.vue` mounts `Mcp` at `/mcp` and posts each URL to `/api/mcp`. `/mcp?url=<server URL>` is a report's shareable link: the page checks that server again on load, and a check from the input writes its URL into the query with `router.replace`. A fragment such as `#MCP0001-get-blog-post` (`mcpAnchor()`: code and tool, or the code alone) points at one diagnostic. `/mcp/r/<id>` is kept for stored snapshots; no route uses it yet. `server/api/fixtures/mcp/` serves `/api/fixtures/mcp/<client>/<rule>` and `/api/fixtures/mcp/control`, stateless MCP servers over Streamable HTTP built from `@loadsheet/mcp/fixtures`, one per client rule; the handler writes no logs, counters or storage, though the hosting platform's standard request logs (method, URL, status) still apply as for any loadsheet.dev request. `/mcp` is also the docs MCP server: `server/middleware/mcp-page.ts` renders the page for a GET that accepts `text/html` and not `text/event-stream`, whatever its query, and passes every other request to the docs server. `content/docs` holds the docs that the ViteHub CMS edits. Its D1 database stores CMS editor sessions and `mcp_counters`, one count per UTC day and scan or sign-in outcome, never a URL, host or tool name. `app/plugins/legacy-hash.client.ts` redirects the old `/#/…` links.

### Test and build support

- `@loadsheet/fixtures` sanitizes real transcripts into fixtures, and plants canary text that a test fails on if it reaches a Scan, a Report or the cache.
- `scripts/check-tarballs.ts` checks what each published package ships.
- `examples/*.json` are one valid document of each type. Tests parse them, and the UI draws `report.example.json` on the landing page.

## Adding a harness

1. Add the agent's folders to `packages/harnesses/src/locations.ts`, under its `skills` id, then write `packages/harnesses/src/<id>.ts` with `defineHarness`, taking its paths from `agentLocations`. Use the helpers in `inventory.ts` if it only reads what is installed. If it reads transcripts, add a `TranscriptFormat`, and a fixture made with `pnpm --filter @loadsheet/fixtures sanitize`. If it keeps usage in a database or a folder per session, add a `SessionStore` and build its Facts with the helpers in `store-facts.ts`.
2. Add it to `harnesses` and the exports in `src/index.ts`. Update the ordered list of built-in IDs in `packages/harnesses/test/inventory-only.test.ts`.
3. Give it a display name in `core/src/summary.ts` (`NAMES`, plus its folders for grouping fixes) and in `ui/src/lib/report.ts` (`HARNESS`); without one, its id shows. If it can hide a skill from its model, add that fix in `core/src/fixes.ts`.
4. List it in `apps/site/content/docs/guide/index.md` and `reference/index.md`.

## Adding a rule

1. Add its id to `RULES`, its options to the standalone `ConfigSchema`, its types in `types.ts`, and its defaults in `DEFAULT_RULES`. In `schema/src/schemas.ts`, make the new rule entry optional in `ResolvedConfigSchema`, which validates the resolved config embedded in a Report. New reports can include the defaults, but `parseReport` must still accept older v1 reports and share links without the new `config.rules` entry. Run `pnpm --filter @loadsheet/schema generate`.
2. Write `core/src/rules/<id>.ts` with `defineRule` and add it to `rules/index.ts`.
3. Give it its words in `core/src/text.ts`, `core/src/summary.ts` and `ui/src/lib/report.ts`.
4. Document it in `apps/site/content/docs/reference/rules.md` and in `examples/loadsheet.config.example.json`.
