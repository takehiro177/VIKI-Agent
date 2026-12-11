import { defineConfig } from "vitest/config";

// End-to-end runs drive real Microsoft Edge (headless) through playwright-core.
// `runner` and `globalSetup` leave a screenshot and the page logs for every failed test (see
// e2e/evidence.ts); the shots and live configs have neither. Hang guards: a wait that normally
// takes milliseconds fails at 30 s (HANG_GUARD_MS), below the 120 s test and hook timeouts
// (TEST_HANG_GUARD_MS). Both are written as literals because the config cannot import source
// without tripping Vite's native config loader; e2e/harness.test.ts pins them to
// src/testing/hangGuard.ts.
export default defineConfig({
  test: {
    environment: "node",
    include: ["e2e/**/*.test.ts"],
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
    expect: { poll: { timeout: 30_000 } },
    allowOnly: false,
    runner: "./e2e/evidence.ts",
    // The evidence folder is emptied, then the run's shared Vite server starts (e2e/layer/vite.ts).
    globalSetup: ["./e2e/evidenceDir.ts", "./e2e/layer/vite.ts"],
  },
});
