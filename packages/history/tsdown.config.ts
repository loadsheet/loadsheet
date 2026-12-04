import { definePackage } from "../../tsdown.shared.ts";

export default definePackage({
  entry: { index: "src/index.ts", cli: "src/cli.ts" },
  platform: "node",
});
