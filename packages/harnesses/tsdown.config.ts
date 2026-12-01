import { definePackage } from "../../tsdown.shared.ts";

// `./locations` is its own entry so fleetrc bundles the agent locations table without the adapters.
export default definePackage({ entry: ["src/index.ts", "src/locations.ts"] });
