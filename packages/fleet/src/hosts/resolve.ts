// Which hosts a fleet's entries stand for: named hosts as they are, `tag:` entries as Tailscale's
// machines with the tag, each machine once.
import { isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { exec, type Places } from "../io/index.ts";
import { hostKey, isTag, sshHostKey, sshTarget } from "./names.ts";
import {
  type EffectiveDestination,
  effectiveDestination,
  endpointKey,
  retryRouteKey,
} from "./ssh.ts";
import { peerDestinations, type Tailnet, tailnet, type TailscalePeer } from "./tailscale.ts";

/** A host to run on: named in the fleet, or a machine a `tag:` entry expanded to. */
export interface FleetTarget {
  host: string;
  cacheKey?: string;
  endpoint?: string;
  initRetryRoute?: { key?: string };
  refreshPeer?: { key: string; endpoint: string; taggedHost?: string };
  /** The tag the host came from. */
  via?: string;
  /** Tailscale says the machine is offline, so ssh is not tried. */
  offline?: boolean;
  /** Set on a `tag:` entry that could not be expanded: why. */
  error?: string;
}

const LOOKUP_ADDRESSES = `
  const { lookup } = require('node:dns');
  const { readFileSync } = require('node:fs');
  const names = JSON.parse(readFileSync(0, 'utf8'));
  for (const name of names) lookup(name, { all: true }, (error, answers) => {
    if (!error) console.log(JSON.stringify([name, answers.map(({ address }) => address)]));
  });
`;

/** Use the OS resolver (including split DNS), in a process we can stop on timeout. */
async function localAddresses(names: string[], timeoutMs: number) {
  const found = new Map<string, string[]>();
  if (!names.length || timeoutMs <= 0) return found;
  const run = await exec(process.execPath, ["-e", LOOKUP_ADDRESSES], {
    input: JSON.stringify(names),
    timeoutMs,
  });
  for (const line of run.stdout.split("\n")) {
    if (!line) continue;
    try {
      const [name, ips] = JSON.parse(line) as [string, string[]];
      found.set(name, ips);
    } catch {}
  }
  return found;
}

async function verifyAddresses(
  names: string[],
  budget: number,
  addresses?: (name: string) => Promise<string[]>,
) {
  if (!addresses) return localAddresses(names, budget);
  const found = new Map<string, string[]>();
  if (budget <= 0 || !names.length) return found;
  const timer = new AbortController();
  try {
    await Promise.race([
      delay(budget, undefined, { signal: timer.signal }),
      Promise.all(
        names.map(async (name) => {
          try {
            const ips = await addresses(name);
            if (!timer.signal.aborted) found.set(name, ips);
          } catch {}
        }),
      ),
    ]);
  } finally {
    timer.abort();
  }
  return found;
}

const stablePeerKey = (peer: TailscalePeer) => (peer.id ? `tag-peer:id:${peer.id}` : undefined);
/** Whether a target's `cacheKey` names a Tailscale peer by its id, which stays when its addresses change. */
export const stableCacheKey = (key: string) => key.startsWith("tag-peer:id:");

/** What a run learned of a peer, kept under its `cacheKey`: the destinations that reached it, and its endpoint. */
export interface CachedPeer {
  destinations?: readonly string[];
  endpoint?: string;
}

export interface ResolveOptions {
  /**
   * The command the run hands ssh for each host. ssh's config can send a host elsewhere for one
   * command, so destinations are checked with the one that will run.
   */
  remoteCommand: string;
  /** What earlier runs kept, by `cacheKey`; a named host listed as a peer's destination is checked against Tailscale. */
  cached?: Readonly<Record<string, CachedPeer>>;
  /** How a name resolves to addresses; the OS resolver by default. */
  addresses?: (name: string) => Promise<string[]>;
  timeoutMs?: number;
  /** Give each target that is a Tailscale peer an `initRetryRoute`, so a retry can check its route is unchanged. */
  retryRoutes?: boolean;
  /** Nothing will run: no `refreshPeer` is set. */
  dryRun?: boolean;
  /** Gets each named host a tag's machine already covers, with the same user and port. */
  coveredByTags?: Set<string>;
}

/**
 * The hosts to run on: the explicit ones as they are, and each `tag:` entry as every tailnet
 * machine with that tag, preferring MagicDNS and falling back to a Tailscale IP. Online tag
 * destinations must resolve to the peer after OpenSSH configuration is applied. Tailscale is
 * asked once for tags or to verify a cached tagged destination. Explicit SSH names retain their
 * spelling unless verified to reach the same peer with the same user and port. Numeric IPv6
 * spellings are normalized separately. An explicit host wins over a tag's match for its machine,
 * whatever its user or port, and the first tag wins over later ones. An empty tag or a peer with
 * no usable name or address gets a warning; failures to expand or verify get an `error`.
 */
export async function resolveHosts(
  places: Places,
  entries: readonly string[],
  {
    remoteCommand,
    cached = {},
    addresses,
    timeoutMs = 30_000,
    retryRoutes = false,
    dryRun = false,
    coveredByTags,
  }: ResolveOptions,
): Promise<{
  targets: FleetTarget[];
  warnings: string[];
  enrollment: Map<string, FleetTarget[] | null>;
  /** This machine as Tailscale lists it, when Tailscale was asked. */
  self?: Tailnet["self"];
}> {
  const warnings: string[] = [];
  const tagNames = new Set(entries.filter(isTag).map((entry) => entry.toLowerCase()));
  const explicit = [...new Set(entries.filter((entry) => !isTag(entry)))];
  const variants = new Map<string, Set<string>>();
  for (const entry of explicit) {
    const { machine } = sshTarget(entry);
    const folded = hostKey(machine);
    const names = variants.get(folded) ?? new Set<string>();
    names.add(sshHostKey(machine));
    variants.set(folded, names);
  }
  const cachedDestinations = new Set(
    explicit.length
      ? Object.entries(cached).flatMap(([key, record]) =>
          stableCacheKey(key) && record.endpoint ? (record.destinations ?? []) : [],
        )
      : [],
  );
  const probes = explicit.filter((entry) => cachedDestinations.has(entry));
  const answer: Tailnet | { error: string } = tagNames.size
    ? await tailnet(places)
    : probes.length
      ? await tailnet(places, Math.min(1500, timeoutMs))
      : { peers: [], magicDNS: true };
  const peerOf = new Map<
    string,
    { peer: TailscalePeer; index: number; target: EffectiveDestination }
  >();
  const destination = new Map<TailscalePeer, FleetTarget>();
  const refresh = new Map<string, NonNullable<FleetTarget["refreshPeer"]>>();
  const aliases = new Map<string, string>();
  if ("peers" in answer) {
    const peers = answer.peers.map((peer, index) => ({
      peer,
      index,
      ...peerDestinations(peer, answer.magicDNS),
    }));
    const tagged = peers.filter(({ peer }) =>
      peer.tags.some((tag) => tagNames.has(tag.toLowerCase())),
    );
    const budget = Math.min(1500, timeoutMs);
    const probeTimeout = budget / 2;
    const deadline = performance.now() + budget;
    const entriesToProbe = new Set([
      ...(tagged.length ? explicit : probes),
      ...explicit.filter(
        (entry) => (variants.get(hostKey(sshTarget(entry).machine))?.size ?? 0) > 1,
      ),
      ...tagged.flatMap(({ peer, dns, ips }) =>
        peer.online ? [...(dns ? [dns] : []), ...ips] : [],
      ),
    ]);
    const pending = entriesToProbe.values();
    const effective = new Map<string, EffectiveDestination>();
    await Promise.all(
      Array.from({ length: Math.min(12, entriesToProbe.size) }, async () => {
        for (const entry of pending) {
          const target = await effectiveDestination(
            places,
            entry,
            remoteCommand,
            timeoutMs,
            probeTimeout,
          );
          if (target) effective.set(entry, target);
        }
      }),
    );
    const names = new Set<string>();
    for (const { name } of effective.values()) if (!isIP(name)) names.add(name);
    const found = await verifyAddresses(
      [...names],
      Math.max(probeTimeout, deadline - performance.now()),
      addresses,
    );
    const matches = ({ name, family }: EffectiveDestination, { ips }: (typeof peers)[number]) => {
      const resolved = (isIP(name) ? [name] : (found.get(name) ?? [])).filter(
        (ip) => !family || isIP(ip) === (family === "inet" ? 4 : 6),
      );
      const keys = ips.map(hostKey);
      return resolved.length > 0 && resolved.every((ip) => keys.includes(hostKey(ip)));
    };
    for (const entry of explicit) {
      const target = effective.get(entry);
      if (!target) continue;
      const endpoint = endpointKey(target);
      if (endpoint) aliases.set(entry, endpoint);
      const candidates = peers.filter((candidate) => matches(target, candidate));
      const candidate = candidates.length === 1 ? candidates[0] : undefined;
      if (!candidate) continue;
      if (tagged.length) peerOf.set(entry, { ...candidate, target });
      const key = stablePeerKey(candidate.peer);
      if (cachedDestinations.has(entry) && candidate.ips.length && key && endpoint)
        refresh.set(entry, { key, endpoint });
    }
    for (const candidate of tagged) {
      const { peer, dns, ips } = candidate;
      const preferred = dns ?? ips[0];
      if (!preferred) continue;
      const cacheKey = stablePeerKey(peer) ?? `tag-peer:address:${hostKey(ips[0] ?? preferred)}`;
      if (!peer.online) {
        destination.set(peer, { host: preferred, cacheKey, offline: true });
        continue;
      }
      const candidates = dns ? [dns, ...ips] : ips;
      destination.set(peer, {
        host: preferred,
        cacheKey,
        error: "could not verify an SSH route to the Tailscale peer",
      });
      for (const host of candidates) {
        const target = effective.get(host);
        if (!target || !matches(target, candidate)) continue;
        const endpoint = stableCacheKey(cacheKey) ? endpointKey(target) : undefined;
        const initRetryRoute = retryRoutes ? { key: retryRouteKey(target) } : undefined;
        destination.set(peer, {
          host,
          cacheKey,
          endpoint,
          ...(initRetryRoute && { initRetryRoute }),
        });
        break;
      }
    }
    if (!dryRun || coveredByTags) {
      for (const entry of explicit) {
        const candidate = peerOf.get(entry);
        const selected = candidate && destination.get(candidate.peer);
        const target = effective.get(entry);
        if (!selected?.cacheKey || selected.error || selected.offline || !target) continue;
        const taggedTarget = effective.get(selected.host);
        const { user, port } = sshTarget(entry);
        if (
          !user &&
          !port &&
          taggedTarget &&
          endpointKey(taggedTarget) &&
          target.user === taggedTarget.user &&
          target.port === taggedTarget.port
        )
          coveredByTags?.add(entry);
        const canRefresh = !dryRun && stableCacheKey(selected.cacheKey);
        if (canRefresh && selected.endpoint && aliases.get(entry) === selected.endpoint)
          refresh.set(entry, {
            key: selected.cacheKey,
            endpoint: selected.endpoint,
            taggedHost: selected.host,
          });
      }
    }
  }
  const explicitPeers = new Map<TailscalePeer, string>();
  for (const [entry, { peer }] of peerOf) {
    if (!explicitPeers.has(peer)) explicitPeers.set(peer, entry);
  }
  const seen = new Map<string, FleetTarget>();
  const namedTargets = new Map<string, FleetTarget>();
  for (const entry of explicit) {
    const target = sshTarget(entry);
    const peer = peerOf.get(entry);
    const endpoint = aliases.get(entry);
    const machine = peer
      ? `peer:${peer.index}`
      : endpoint
        ? `endpoint:${endpoint}`
        : `host:${sshHostKey(target.machine)}`;
    const key = [machine, target.user, target.port, peer?.target.user, peer?.target.port].join(
      "\0",
    );
    let dispatch = seen.get(key);
    if (!dispatch) {
      const refreshPeer = refresh.get(entry);
      const initRetryRoute =
        retryRoutes && peer && explicitPeers.get(peer.peer) === entry && destination.has(peer.peer)
          ? { key: retryRouteKey(peer.target) }
          : undefined;
      dispatch = {
        host: entry,
        ...(refreshPeer && { refreshPeer }),
        ...(initRetryRoute && { initRetryRoute }),
      };
      seen.set(key, dispatch);
    }
    namedTargets.set(entry, dispatch);
  }
  const taggedTargets = new Map<TailscalePeer, FleetTarget>();
  const enrollment = new Map<string, FleetTarget[] | null>();
  const targets = new Set<FleetTarget>();
  for (const entry of entries) {
    const named = namedTargets.get(entry);
    if (named) {
      targets.add(named);
      enrollment.set(entry, [named]);
      continue;
    }
    if ("error" in answer) {
      targets.add({ host: entry, via: entry, error: answer.error });
      continue;
    }
    const tag = entry.toLowerCase();
    const matches = answer.peers.filter((peer) => peer.tags.some((t) => t.toLowerCase() === tag));
    if (matches.length === 0)
      warnings.push(`${entry} matches no machine on your tailnet besides this one`);
    const requiredTargets: FleetTarget[] = [];
    for (const peer of matches) {
      const selected = destination.get(peer);
      if (!selected) {
        warnings.push(
          `${entry}: skipped a machine Tailscale calls ${JSON.stringify(peer.dns || peer.host)}, which has no name or address ssh takes`,
        );
        continue;
      }
      const explicitPeer = explicitPeers.get(peer);
      let dispatch = explicitPeer ? namedTargets.get(explicitPeer) : taggedTargets.get(peer);
      if (!dispatch) {
        dispatch = { ...selected, via: entry };
        taggedTargets.set(peer, dispatch);
        targets.add(dispatch);
      }
      requiredTargets.push(dispatch);
    }
    if (matches.length > 0)
      enrollment.set(entry, requiredTargets.length === matches.length ? requiredTargets : null);
  }
  return {
    targets: [...targets],
    warnings,
    enrollment,
    ...("peers" in answer && answer.self && { self: answer.self }),
  };
}

/**
 * The entries of `wanted` that `entries`, a manifest's fleet, does not cover yet: a host not named
 * there and, unless it names a user or a port, not on the tailnet under one of its tags; and a tag
 * not there. Tailscale is asked only when it could matter; when it can't say, a tag covers nothing.
 */
export async function notInFleet(
  places: Places,
  entries: readonly string[],
  wanted: readonly string[],
  {
    remoteCommand,
    cached,
    timeoutMs = 30_000,
  }: Pick<ResolveOptions, "remoteCommand" | "cached" | "timeoutMs">,
): Promise<string[]> {
  const key = (entry: string) => {
    const { machine, user, port } = sshTarget(entry);
    return [sshHostKey(machine), user, port].join("\0");
  };
  const bare = (entry: string) => {
    const { user, port } = sshTarget(entry);
    return !user && !port;
  };
  const names = entries.filter((entry) => !isTag(entry));
  const named = new Set(names.map(key));
  const selectors = entries.filter(isTag);
  const tags = new Set(selectors.map((tag) => tag.toLowerCase()));
  const candidates = wanted.filter((entry) => !isTag(entry) && !named.has(key(entry)));
  const tagged = new Set<string>();
  if (selectors.length && candidates.some(bare))
    await resolveHosts(places, [...selectors, ...candidates.filter(bare)], {
      remoteCommand,
      cached,
      timeoutMs,
      dryRun: true,
      coveredByTags: tagged,
    });
  const endpoints = new Map<string, Promise<string | undefined>>();
  const endpoint = (entry: string) => {
    let pending = endpoints.get(entry);
    if (!pending) {
      pending = effectiveDestination(
        places,
        entry,
        remoteCommand,
        timeoutMs,
        Math.min(750, timeoutMs),
      ).then((target) => (target ? endpointKey(target) : undefined));
      endpoints.set(entry, pending);
    }
    return pending;
  };
  const compare = async (entry: string, others: string[]) => {
    if (!others.length) return false;
    const actual = await endpoint(entry);
    return actual !== undefined && (await Promise.all(others.map(endpoint))).includes(actual);
  };
  const missing: string[] = [];
  for (const entry of wanted) {
    if (isTag(entry)) {
      const tag = entry.toLowerCase();
      if (!tags.has(tag)) missing.push(entry);
      tags.add(tag);
      continue;
    }
    if (named.has(key(entry)) || tagged.has(entry)) continue;
    const { machine, user, port } = sshTarget(entry);
    const variants = names.filter((name) => {
      const other = sshTarget(name);
      return (
        user === other.user && port === other.port && hostKey(machine) === hostKey(other.machine)
      );
    });
    if (await compare(entry, variants)) continue;
    missing.push(entry);
    names.push(entry);
    named.add(key(entry));
  }
  return missing;
}
