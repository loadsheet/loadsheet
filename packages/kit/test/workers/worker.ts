import { serveTranscripts } from "../../src/node/index.ts";
import { countingFormat } from "./format.ts";
import { driverStore, storedHarness } from "./stored.ts";

serveTranscripts((id) => (id === "counting" ? countingFormat : undefined), {
  harness: (id) => (id === storedHarness.id ? storedHarness : undefined),
  stores: [driverStore],
});
