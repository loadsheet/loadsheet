# Prompt for checking an MCP server's answers

`loadsheet mcp <url>` reads what an MCP server lists. To see what its answers cost the model, loadsheet needs a recorded session: the server's `initialize` result, its `tools/list`, and a few calls with what came back. Your agent is already connected to the server, so it can record one with its own client and run the check. It calls only tools the server marks read-only, and loadsheet saves nothing.

Copy everything in the block below into Claude Code, Codex or another coding agent that has the MCP server connected.

```text
Record a session from an MCP server you are connected to, check it with loadsheet, and help me
fix what it finds. Change nothing until I accept a fix.

1. If more than one MCP server is connected, ask me which one to check. SERVER below is that one.
2. Write `mcp-session.json` with what your client received from SERVER, copied, never invented:
   - `initialize`: its `protocolVersion`, `serverInfo` and `instructions`; leave out what you
     can't see.
   - `tools`: every tool SERVER lists, each entry as listed: `name` (without any prefix your
     client adds, such as `mcp__server__`), `title`, `description`, `inputSchema`,
     `outputSchema`, `annotations`.
   - `calls`: an empty array for now.
3. Pick the tools whose `annotations.readOnlyHint` is `true`. Never call any other tool, however
   harmless it looks. If your client doesn't show you annotations, say so, list the tools that
   look read-only, and call only those I confirm only read.
4. Call each picked tool once with small, typical arguments (a short query, a low limit), and one
   tool that looks something up once more with an id that doesn't exist, so the check sees an
   error answer. Use no personal data I haven't given you for this.
5. Append each call to `calls` as `{ "name", "arguments", "result" }`. `result` is the tools/call
   result exactly as it came back: `content`, `structuredContent`, `isError` and `_meta`, with
   each text unchanged (no reformatting, trimming or pretty-printing). If your client cut or
   changed a result, tell me which.
6. Run `npx loadsheet mcp mcp-session.json --json` and keep its stdout, the report. Exit code 2
   means the file is invalid: fix it as stderr says and run it again. 0 and 1 both give a report.
7. Present the report to me in plain words:
   - `budget`: the tokens the tools list costs before any call (`total`, `instructions`), and
     the three tools in `budget.tools` with the highest `total`.
   - `diagnostics` with severity `error` or `warn`: what each client does wrong, and its `fix`.
   - `advice`: each `rule` once, with its `message`, `fix` and the tools it names.
   - `answers`: for each call, its `tokens`, the `removable` share, its `causes` biggest first
     (each `cause`, its `tokens` and the `keys` it appears in), its `advice` and the
     `clientFindings` that are not `info`.
   Then name the one change that would save the most tokens per call.
8. If SERVER's source is in this workspace, offer the fixes one at a time, starting with that
   one, and apply only those I accept. Otherwise, write them up for the server's maintainers.
9. `mcp-session.json` holds real answers. Keep it out of commits, and delete it when we are done
   unless I ask to keep it.

For a Streamable HTTP server you can reach, `npx loadsheet mcp <url> --call samples.json` does
steps 2 to 5 itself from `samples.json`, `[{ "name", "arguments" }]`: it calls only the tools
listed with `readOnlyHint` true and names every other one it skipped.
```

Without an agent, `npx loadsheet mcp <url> --call samples.json` checks the answers of the read-only tools you list, and `loadsheet mcp check-result --tool <name>` checks one result piped on stdin.
