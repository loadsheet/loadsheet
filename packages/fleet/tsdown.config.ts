import { definePackage } from "../../tsdown.shared.ts";

// The four entries of the library. Its dependencies stay external: the caller installs them.
export default definePackage({
  entry: {
    io: "src/io/index.ts",
    definitions: "src/definitions/index.ts",
    hosts: "src/hosts/index.ts",
    sync: "src/sync/index.ts",
  },
  platform: "node",
});
