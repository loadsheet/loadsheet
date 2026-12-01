# loadsheet

Reports which skills, instruction files and MCP servers cost your coding agents context without being used. It reads Claude Code's and Codex's session transcripts on your machine, and with `--fleet` on the other machines fleetrc names, and edits none of your files.

```sh
npx loadsheet            # this machine's report
npx loadsheet claude     # Claude Code, item by item
npx loadsheet --full     # every finding and fix in full
npx loadsheet --json     # the Report as JSON, schema 1
npx loadsheet --fleet    # this machine and the fleet fleetrc's last sync recorded, over ssh
npx loadsheet --fleet box,vps  # this machine and the hosts named, over ssh
npx loadsheet usage      # sessions, tokens and pull requests per project and model
npx loadsheet ./skills   # weigh a skill pack, with no usage data
npx loadsheet build      # the report as a web page in ./loadsheet-report
npx loadsheet --ui       # the same page, served on 127.0.0.1
npx loadsheet mcp <url>  # what each MCP client does with a server's tools
```

`npx loadsheet --help` lists every option. Bare `--fleet` reads the hosts [fleetrc](https://github.com/words-with-agents/fleetrc) recorded in its `hosts.json`: run `npx fleetrc sync` once, or name the hosts. `loadsheet fleet` moved to fleetrc: run `npx fleetrc` with the same arguments.

To have your agent apply the fixes you accept, paste it the prompt in [`docs/agent-prompt.md`](https://github.com/words-with-agents/loadsheet/blob/main/docs/agent-prompt.md). To have it check what an MCP server's answers cost, paste it [`docs/mcp-session-prompt.md`](https://github.com/words-with-agents/loadsheet/blob/main/docs/mcp-session-prompt.md).

The first run reads every transcript and can take a minute; it prints its progress on stderr, and later runs read only what changed.

A Report holds counters, names, your skills' descriptions and your threads' titles: no other transcript text, tool input or output, file bodies, session ids, environment values or home paths. A report you share through loadsheet.dev drops the descriptions and titles too. The Report's JSON Schema is at https://loadsheet.dev/schema/v1.json.

MIT licensed.
