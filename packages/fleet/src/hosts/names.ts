// The names a fleet entry can take, and how two of them are compared.
import { isIP } from "node:net";

const USER = "[A-Za-z0-9._-]+";
/** A hostname, an ssh_config alias, an IPv4 address, or an IPv6 address with an optional zone. */
const NAME = "(?:[A-Za-z0-9_][A-Za-z0-9._-]*|[0-9A-Fa-f:.]*:[0-9A-Fa-f:.]*(?:%[A-Za-z0-9._-]+)?)";
const BRACKETED = "\\[[0-9A-Fa-f:.]+(?:%[A-Za-z0-9._-]+)?\\]";
const PLAIN_HOST = new RegExp(`^(?:${USER}@)?${NAME}$`);
const SSH_URL = new RegExp(
  `^ssh://(?:${USER}@)?(?:[A-Za-z0-9_][A-Za-z0-9._-]*|${BRACKETED})(?::[0-9]{1,5})?$`,
);

/**
 * Why `host` cannot be handed to ssh, or undefined when it can: `host`, `user@host`, an IP address,
 * an ssh_config alias, or `ssh://user@host:port`. Nothing that ssh would read as an option or a
 * shell would split.
 */
export function hostProblem(host: string): string | undefined {
  const invalid = `"${host}" is not a host name, user@host, an IP address or ssh://user@host:port`;
  if (host.startsWith("ssh://")) return SSH_URL.test(host) ? undefined : invalid;
  if (host.startsWith("-")) return `"${host}" starts with "-", so ssh would read it as an option`;
  if (/^(?:[^@]+@)?[A-Za-z0-9_][A-Za-z0-9._-]*:[0-9]+$/.test(host))
    return `"${host}" has a port; write it as ssh://${host}`;
  return PLAIN_HOST.test(host) ? undefined : invalid;
}

/** A `tag:<name>` fleet entry: Tailscale's rule for a tag name, a letter and then letters, digits or dashes. */
const TAG = /^tag:[A-Za-z][A-Za-z0-9-]*$/;

export const isTag = (entry: string) => entry.startsWith("tag:");

/** Why `entry`, which starts with `tag:`, is not a Tailscale tag, or undefined when it is one. */
export function tagProblem(entry: string): string | undefined {
  if (TAG.test(entry)) return undefined;
  return `"${entry}" is not a Tailscale tag: write tag: and then a letter followed by letters, digits or dashes, such as "tag:servers"`;
}

/** Why a fleet entry, a host or a `tag:`, cannot be used, or undefined when it can. */
export const fleetEntryProblem = (entry: string) =>
  isTag(entry) ? tagProblem(entry) : hostProblem(entry);

/**
 * Whether a name or address `tailscale status` gave is one to hand ssh: a DNS name or an IP
 * address, nothing ssh reads as an option or a user (`-oProxyCommand=x`, `user@x`).
 */
export const tailnetHost = (host: string) =>
  !hostProblem(host) &&
  (isIP(host) !== 0 ||
    /^[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9_-]*[A-Za-z0-9])?)*$/.test(
      host,
    ));

/**
 * A host name or address, normalised for comparing: lower case, no trailing dot, an IPv6 address
 * in its shortest form (`fd7a:0::9` is `fd7a::9`). A short name and a MagicDNS name are one
 * machine only when Tailscale says so: two tailnets can each have a `vps`.
 */
export function hostKey(host: string): string {
  const name = host.replace(/\.$/, "").toLowerCase();
  if (name.includes(":")) {
    const [address = "", zone] = name.split("%", 2);
    let canonical = address;
    try {
      canonical = new URL(`http://[${address}]/`).hostname.slice(1, -1);
    } catch {}
    return zone === undefined ? canonical : `${canonical}%${zone}`;
  }
  return name;
}

export function sshHostKey(host: string): string {
  const zone = host.indexOf("%");
  if (zone >= 0 && isIP(host) === 6) return hostKey(host.slice(0, zone)) + host.slice(zone);
  return isIP(host) ? hostKey(host) : host;
}

/**
 * The machine, user and port a fleet entry names: `host`, `user@host`, a bare IP address (IPv6
 * has no port there, so its last group stays), or `ssh://[user@]host[:port]` with the host in
 * brackets for IPv6. A port is kept as written, since `~/.ssh/config` may give the bare name
 * another one.
 */
export function sshTarget(entry: string): { machine: string; user: string; port: string } {
  const url = entry.startsWith("ssh://");
  let rest = url ? entry.slice("ssh://".length) : entry;
  const at = rest.lastIndexOf("@");
  const user = at >= 0 ? rest.slice(0, at) : "";
  rest = rest.slice(at + 1);
  let port = "";
  if (url) {
    const parts = rest.match(/^(?:\[([^\]]*)\]|([^:]*))(?::([0-9]+))?$/);
    if (parts) {
      rest = parts[1] ?? parts[2] ?? rest;
      port = parts[3] ?? "";
    }
  }
  return { machine: rest, user, port };
}
