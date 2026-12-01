// What Tailscale says about the tailnet: `tailscale status --json`, and the peers in it.
import { isIP } from "node:net";
import { join } from "node:path";
import { envName, exec, isRecord, notInstalled, type Places, program } from "../io/index.ts";
import { hostProblem, tailnetHost } from "./names.ts";

const MAC_APP_CLI = "/Tailscale.app/Contents/MacOS/Tailscale";

/**
 * Where Tailscale's installers put its CLI, tried when `tailscale` is not on PATH. The macOS app
 * never puts its CLI on PATH, and over SSH a Mac's PATH has no Homebrew folder either.
 */
export function tailscaleFallbacks(platform = process.platform, env = process.env): string[] {
  if (platform === "darwin")
    return [
      "/opt/homebrew/bin/tailscale",
      "/usr/local/bin/tailscale",
      `/Applications${MAC_APP_CLI}`,
    ];
  if (platform === "win32")
    return [join(env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe")];
  return [];
}

/**
 * `tailscale status --json` with `args`, parsed, or why Tailscale could not answer. The program's
 * `<PROGRAM>_TAILSCALE` variable names another CLI to run.
 */
export async function tailscaleStatus(
  places: Places,
  args: readonly string[],
  timeoutMs: number,
  fallbacks = tailscaleFallbacks(),
): Promise<{ status: Record<string, unknown> } | { error: string }> {
  const override = envName(places, "TAILSCALE");
  const useFallbacks = !process.env[override];
  const { command, prefix } = program(override, "tailscale");
  const statusArgs = ["status", "--json", ...args];
  const options = { timeoutMs, maxOutput: 64 * 1024 * 1024 };
  let run = await exec(command, [...prefix, ...statusArgs], options);
  if (run.spawnError === "ENOENT" && useFallbacks) {
    for (const file of fallbacks) {
      const env = file.endsWith(MAC_APP_CLI)
        ? { ...process.env, TAILSCALE_BE_CLI: "1" }
        : undefined;
      const candidate = await exec(file, statusArgs, { ...options, env });
      if (!candidate.spawnError || candidate.timedOut) {
        run = candidate;
        break;
      }
      if (run.spawnError === "ENOENT" && candidate.spawnError !== "ENOENT") run = candidate;
    }
  }
  if (run.spawnError === "ENOENT") return { error: notInstalled(command, "tailscale", override) };
  if (run.timedOut)
    return { error: `\`tailscale status\` did not answer within ${timeoutMs / 1000} s` };
  if (run.code !== 0) {
    const said = run.stderr.trim().split("\n")[0] || `exit ${run.code}`;
    return { error: `\`tailscale status\` failed: ${said}` };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(run.stdout);
  } catch {
    return { error: "`tailscale status --json` printed something that is not JSON" };
  }
  if (!isRecord(parsed)) return { error: "`tailscale status --json` printed no status" };
  if (parsed.BackendState === "NeedsLogin" || parsed.BackendState === "NoState")
    return { error: "Tailscale is not logged in; run `tailscale up`" };
  if (parsed.BackendState === "Stopped")
    return { error: "Tailscale is stopped; run `tailscale up`" };
  return { status: parsed };
}

export interface TailscalePeer {
  id?: string;
  /** The first label of its MagicDNS name, which ssh and `fleet add` take on the tailnet. */
  host: string;
  /** Its MagicDNS name without the trailing dot, or "" when it has none. */
  dns: string;
  ips: string[];
  tags: string[];
  online: boolean;
}

/** What `tailscale status --json` says: the peers, and whether MagicDNS names reach them. */
export interface Tailnet {
  peers: TailscalePeer[];
  /** False when the tailnet has MagicDNS off, so only a peer's Tailscale IP reaches it. */
  magicDNS: boolean;
  /** This machine, which Tailscale lists under Self: its MagicDNS name, or "", and its tags. */
  self?: { dns: string; tags: string[] };
}

/** The machines on the tailnet other than this one, or why Tailscale could not list them. */
export async function tailnet(
  places: Places,
  timeoutMs = 10_000,
): Promise<Tailnet | { error: string }> {
  const found = await tailscaleStatus(places, [], timeoutMs);
  if ("error" in found) return found;
  const parsed = found.status;
  const self = isRecord(parsed.Self) ? parsed.Self : {};
  const peers = Object.values(isRecord(parsed.Peer) ? parsed.Peer : {}).flatMap((peer) => {
    if (!isRecord(peer)) return [];
    // Tailscale lists this machine under Self, not Peer; a Peer entry that is Self is skipped all the same.
    if (peer.PublicKey !== undefined && peer.PublicKey === self.PublicKey) return [];
    const dns = typeof peer.DNSName === "string" ? peer.DNSName.replace(/\.$/, "") : "";
    // HostName is the machine's own name, which can have spaces ("Maxi's MacBook Pro").
    const host = dns.split(".")[0] || (typeof peer.HostName === "string" ? peer.HostName : "");
    const strings = (value: unknown) =>
      Array.isArray(value)
        ? value.filter((item): item is string => typeof item === "string" && item !== "")
        : [];
    return [
      {
        id: typeof peer.ID === "string" && peer.ID ? peer.ID : undefined,
        host,
        dns,
        ips: strings(peer.TailscaleIPs),
        tags: strings(peer.Tags),
        online: peer.Online === true,
      },
    ];
  });
  // Older Tailscale versions leave CurrentTailnet out; MagicDNS is on unless it says otherwise.
  const current = isRecord(parsed.CurrentTailnet) ? parsed.CurrentTailnet : {};
  return {
    peers,
    magicDNS: current.MagicDNSEnabled !== false,
    self: {
      dns: typeof self.DNSName === "string" ? self.DNSName.replace(/\.$/, "") : "",
      tags: Array.isArray(self.Tags)
        ? self.Tags.filter((tag): tag is string => typeof tag === "string")
        : [],
    },
  };
}

export function peerDestinations(peer: TailscalePeer, magicDNS: boolean) {
  return {
    dns: magicDNS && tailnetHost(peer.dns) ? peer.dns : undefined,
    ips: peer.ips.filter((ip) => !hostProblem(ip) && isIP(ip) !== 0),
  };
}

/** Named host suggestions and all peers with a possible tag destination, from one status query. */
export async function fleetSuggestions(places: Places) {
  const answer = await tailnet(places);
  if ("error" in answer) return { named: [], taggable: [] };
  return {
    named: answer.peers.filter((peer) => peer.host && tailnetHost(peer.host)),
    taggable: answer.peers.filter((peer) => {
      const { dns, ips } = peerDestinations(peer, answer.magicDNS);
      return dns || ips.length > 0;
    }),
  };
}
