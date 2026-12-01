import { definePackage } from "../../tsdown.shared.ts";

// `./messages` is its own entry so the walk that hands over a message's text is in no chunk that
// `./node` loads: the scan, its worker and the CLI import `@loadsheet/kit/node` and never reach it.
export default definePackage({
  entry: { index: "src/index.ts", node: "src/node/index.ts", messages: "src/node/messages.ts" },
});
