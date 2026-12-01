export { type Places, standardPlaces } from "../io/places.ts";
export { fleetEntryProblem, hostProblem, isTag, tagProblem } from "./names.ts";
export { recordedHosts, recordHosts } from "./record.ts";
export { configuredManifestHosts } from "./configured.ts";
export {
  type CachedPeer,
  type FleetTarget,
  notInFleet,
  resolveHosts,
  type ResolveOptions,
  stableCacheKey,
} from "./resolve.ts";
export { runOnHosts, type RunResult } from "./run.ts";
export { shCommand, sshRoute, sshRun } from "./ssh.ts";
export {
  fleetSuggestions,
  type Tailnet,
  tailnet,
  type TailscalePeer,
  tailscaleFallbacks,
  tailscaleStatus,
} from "./tailscale.ts";
