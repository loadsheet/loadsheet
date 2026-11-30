import { defineConfig } from "vite-plus";

// The fleet project of the root config's tests (see ../../vite.config.ts).
export default defineConfig({
  test: {
    name: "fleet",
    include: ["test/**/*.test.ts"],
    // The sync engine tests run real git against local repositories.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    // On shared CI runners a test that races a timeout or a killed process can lose to a slow
    // machine now and then. A retry runs it again in a fresh temporary folder.
    retry: process.env.CI ? 2 : 0,
  },
});
