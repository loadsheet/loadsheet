import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { definePackage } from "../../tsdown.shared.ts";

const skillsDependencies = ["skills", "nostics", "yaml"];
const fetchAdapter = fileURLToPath(new URL("./src/sync/skills-fetch.ts", import.meta.url));
const skillsManifest = createRequire(import.meta.url).resolve("skills/package.json");
const fromSkills = createRequire(skillsManifest);

// The four entries of the library, built one file per source module so that a bundler that takes
// one function from an entry loads only the modules it needs, not the npm, tar and git code beside
// it in a shared chunk. Only the copy of skills that needs the fetch binding is bundled.
export default definePackage({
  entry: {
    io: "src/io/index.ts",
    definitions: "src/definitions/index.ts",
    hosts: "src/hosts/index.ts",
    sync: "src/sync/index.ts",
  },
  unbundle: true,
  platform: "node",
  deps: { alwaysBundle: skillsDependencies, onlyBundle: skillsDependencies },
  outputOptions: {
    entryFileNames: ({ name }) =>
      `${name.replaceAll("\\", "/").replace(/^node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?/u, "vendor/")}.mjs`,
  },
  plugins: [
    {
      name: "fleet-vendor-notices",
      generateBundle() {
        for (const name of skillsDependencies) {
          const root = dirname(fromSkills.resolve(`${name}/package.json`));
          const notices =
            name === "skills"
              ? ["LICENSE", "ThirdPartyNoticeText.txt", "dist/THIRD-PARTY-LICENSES.md.gz"]
              : ["LICENSE"];
          for (const notice of notices) {
            this.emitFile({
              type: "asset",
              fileName: `third-party/${name}/${notice.replace(/^dist\//u, "")}`,
              source: readFileSync(join(root, notice)),
            });
          }
        }
      },
    },
    {
      name: "fleet-skills-fetch",
      transform(code, id) {
        if (!/[\\/]node_modules[\\/]skills[\\/]dist[\\/].*\.mjs$/u.test(id)) return;
        if (!/\bfetch\(/u.test(code)) return;
        return `import { skillsFetch as fetch } from ${JSON.stringify(fetchAdapter)};\n${code}`;
      },
    },
  ],
});
