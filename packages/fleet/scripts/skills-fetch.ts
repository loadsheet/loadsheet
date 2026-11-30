import { fileURLToPath } from "node:url";
import type { Rolldown } from "tsdown";

/** skills 1.9 has no fetch option. Bind its HTTP calls without changing the importing process. */
export function skillsFetchBinding(): Rolldown.Plugin {
  const adapter = fileURLToPath(new URL("../src/sync/skills-fetch.ts", import.meta.url));
  return {
    name: "fleet-skills-fetch",
    transform(code, id) {
      if (!/[\\/]node_modules[\\/]skills[\\/]dist[\\/].*\.mjs$/.test(id)) return;
      if (!/\bfetch\(/.test(code)) return;
      return `import { skillsFetch as fetch } from ${JSON.stringify(adapter)};\n${code}`;
    },
  };
}
