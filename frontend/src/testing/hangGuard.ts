// A hang guard, not a budget: a wait for something that normally happens in milliseconds
// (findBy*, waitFor) fails only when that thing hangs. Thirty seconds, the Python suite's
// HANG_GUARD_S, since parallel full runs on a busy machine have stalled such waits past five.
export const HANG_GUARD_MS = 30_000;

// Whole-test and hook timeout, above HANG_GUARD_MS so a hung wait reports what it waited for
// instead of "Test timed out".
export const TEST_HANG_GUARD_MS = 120_000;
