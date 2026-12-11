import { defineConfig } from "vitest/config";

// End-to-end runs drive real Microsoft Edge (headless) through playwright-core.
// `runner` and `globalSetup` leave a screenshot and the page logs for every failed test (see
// e2e/evidence.ts); the shots and live configs have neither. Hang guards: a wait that normally
// takes milliseconds fails at 30 s (HANG_GUARD_MS), below the 120 s test and hook timeouts
// (TEST_HANG_GUARD_MS). Both are written as literals because the config cannot import source
// without tripping Vite's native config loader; e2e/harness.test.ts pins them to
// src/testing/hangGuard.ts.
//
// Four files run at a time. Every file has its own worker process and its own Edge; a file that
// needs the app starts its own scratch server on a free port, and the page-mocked files share the
// run's one Vite server. Measured on Windows beside the open app (2026-12-11, 59 files): one file
// at a time 1,227 s, two 643 s, four 382 s, six 303 s, eight 287 s. Six and eight added failures
// of their own load (voice, terminals); four added none.
export default defineConfig({
  test: {
    environment: "node",
    include: ["e2e/**/*.test.ts"],
    maxWorkers: 4,
    testTimeout: 120_000,
    hookTimeout: 120_000,
    expect: { poll: { timeout: 30_000 } },
    allowOnly: false,
    runner: "./e2e/evidence.ts",
    // The evidence folder is emptied, then the run's shared Vite server starts (e2e/layer/vite.ts).
    globalSetup: ["./e2e/evidenceDir.ts", "./e2e/layer/vite.ts"],
  },
});
