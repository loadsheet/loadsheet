import { definePackage } from "../../tsdown.shared.ts";

// The four entries of the library, built one file per source module so that a bundler that takes
// one function from an entry loads only the modules it needs, not the npm, tar and git code beside
// it in a shared chunk. Its dependencies stay external: the caller installs them.
export default definePackage({
  entry: {
    io: "src/io/index.ts",
    definitions: "src/definitions/index.ts",
    hosts: "src/hosts/index.ts",
    sync: "src/sync/index.ts",
  },
  unbundle: true,
  platform: "node",
});
