// The fleet a program last saw, kept in its state folder for another program to run on.
import { resolve } from "node:path";
import {
  isRecord,
  placePaths,
  type Places,
  readJsonOrNothing,
  sha256,
  writeJson,
} from "../io/index.ts";

const profile = (places: Places) => sha256(resolve(places.config));

/**
 * The fleet entries `recordHosts` kept in `<places.state>/hosts.json`, or undefined when there is
 * no such file or it is not `{"version": 1, "hosts": [<string>...]}`.
 */
export function recordedHosts(places: Places): string[] | undefined {
  let raw: unknown;
  try {
    raw = readJsonOrNothing(placePaths(places).hosts());
  } catch {
    return undefined;
  }
  if (!isRecord(raw) || raw.version !== 1 || !Array.isArray(raw.hosts)) return undefined;
  if (raw.profile !== profile(places)) return undefined;
  const hosts = raw.hosts;
  return hosts.every((host): host is string => typeof host === "string") ? [...hosts] : undefined;
}

/** Keeps `entries`, a fleet's hosts and tags, in `<places.state>/hosts.json`, replacing it whole. */
export function recordHosts(places: Places, entries: readonly string[]): void {
  writeJson(placePaths(places).hosts(), {
    version: 1,
    profile: profile(places),
    hosts: [...entries],
  });
}
