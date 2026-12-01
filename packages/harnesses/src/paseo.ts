// Paseo (`$PASEO_HOME/agents/<project>/<agent id>.json`, `~/.paseo` by default): one JSON record
// per agent its daemon ran, written under a folder named after the agent's working directory. A
// record names the provider that ran it and that provider's own session id, so the sessions it
// drove are credited `via: "paseo"` wherever loadsheet reads them: Claude Code's transcripts (the
// session id names the file, and its subagents' files sit under it), Codex's rollouts (the thread
// id), OpenCode's database (the `session` row's id) and Pi's session files (the id in the file's
// name). Paseo keeps no tokens, so a provider loadsheet has no reader for counts one session per
// record, on the day it was created, in its working directory's project. Paseo's `claude` provider
// is `claude-code`. A custom provider in `$PASEO_HOME/config.json` (`agents.providers.<id>.extends`)
// runs on the one it extends, through a chain of custom ones as Paseo resolves it: one that ends at
// `claude`, `codex`, `opencode` or `pi` is that harness, so its session counts once, from the
// harness's own files. Any other provider id, an ACP agent's too, is its harness id. Of the config
// only `extends` is read.
//
// Paseo resolves `PASEO_HOME` as Node's `path.resolve` does after expanding `~`: a relative one
// under the working directory. Records Paseo marks `internal` are never written, so every record
// is a session someone started. Of a record only its provider, working directory, creation time
// and session ids are read: never its title, labels or prompts, and the ids stay in memory.
import type { Place, SessionDriver } from "@loadsheet/kit";
import { trimSlash } from "./inventory.ts";
import { isAbsolute, normalPath } from "./path.ts";
import { piSessionId } from "./pi-transcripts.ts";
import { harnessOf, projectOfCwd, utcDay } from "./store-facts.ts";

/** Paseo's provider ids that are loadsheet harnesses by another name. */
const HARNESS_OF: Readonly<Record<string, string>> = { claude: "claude-code" };
/** Paseo's providers whose sessions loadsheet reads from the harness's own files. */
const READ_PROVIDERS: ReadonlySet<string> = new Set(["claude", "codex", "opencode", "pi"]);

/** Paseo's home: `PASEO_HOME` when set, a relative one under the working directory. */
const paseoHome = (place: Place): string => {
  const home = trimSlash(place.home);
  const configured = place.env.PASEO_HOME?.trim();
  if (!configured) return `${home}/.paseo`;
  if (configured === "~" || configured.startsWith("~/")) {
    return normalPath(home + configured.slice(1));
  }
  return normalPath(
    isAbsolute(configured) ? configured : `${place.cwd ?? place.home}/${configured}`,
  );
};

const record = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** Each custom provider's `extends`, from Paseo's config. */
const extendsOf = (config: unknown): Map<string, string> => {
  const providers = record(record(record(config)?.agents)?.providers) ?? {};
  const bases = new Map<string, string>();
  for (const [id, provider] of Object.entries(providers)) {
    const base = record(provider)?.extends;
    if (typeof base === "string" && base) bases.set(id, base);
  }
  return bases;
};

/** The provider a custom one runs on, through its `extends` chain: Paseo's `resolveAdapter`. */
const baseOf = (provider: string, bases: ReadonlyMap<string, string>): string => {
  const seen = new Set<string>();
  let current = provider;
  for (;;) {
    seen.add(current);
    const base = bases.get(current);
    if (!base || seen.has(base)) return current;
    current = base;
  }
};

/** The provider's session ids a record names: what Paseo resumes it by, and what it ran as. */
const sessionIds = (agent: Record<string, unknown>): string[] => {
  const persistence = record(agent.persistence);
  const runtime = record(agent.runtimeInfo);
  const ids = [persistence?.sessionId, persistence?.nativeHandle, runtime?.sessionId];
  return [...new Set(ids.filter((id): id is string => typeof id === "string" && id !== ""))];
};

/** Paseo's agent records. */
export const paseo: SessionDriver = {
  name: "paseo-agents",
  harness: "paseo",
  root: (place) => `${paseoHome(place)}/agents`,
  depth: 1,
  includeRoot: true,
  input: {
    path: (place) => `${paseoHome(place)}/config.json`,
    read: extendsOf,
  },
  read(text, place, input) {
    const agent = record(JSON.parse(text));
    const provider = agent?.provider;
    const base =
      typeof provider === "string" && input instanceof Map ? baseOf(provider, input) : provider;
    const harness = harnessOf(
      typeof base === "string" && READ_PROVIDERS.has(base) ? base : provider,
      HARNESS_OF,
    );
    const day = utcDay(agent?.createdAt);
    if (!agent || !harness || !day) return undefined;
    const ids = sessionIds(agent);
    return {
      harness,
      ids: harness === "pi" ? [...new Set(ids.map((id) => piSessionId(id) ?? id))] : ids,
      ...(harness === "pi" ? { fallback: "missing-transcript" as const } : {}),
      via: "paseo",
      facts: [
        {
          type: "usage-session",
          day,
          via: "paseo",
          project: projectOfCwd(agent.cwd, place),
          thread: "main",
        },
      ],
    };
  },
};
