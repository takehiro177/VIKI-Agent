import { getConfig } from "@testing-library/react";
import { describe, expect, test } from "vitest";
import config from "../../vite.config";
import { HANG_GUARD_MS, TEST_HANG_GUARD_MS } from "./hangGuard";

describe("hang guard", () => {
  test("Testing Library waits use the hang guard", () => {
    expect(getConfig().asyncUtilTimeout).toBe(HANG_GUARD_MS);
  });

  test("the whole-test guard sits above the wait guard", () => {
    expect(TEST_HANG_GUARD_MS).toBeGreaterThan(HANG_GUARD_MS);
  });

  test("Vitest uses the whole-test guard and rejects test.only", () => {
    expect(config.test?.testTimeout).toBe(TEST_HANG_GUARD_MS);
    expect(config.test?.hookTimeout).toBe(TEST_HANG_GUARD_MS);
    expect(config.test?.allowOnly).toBe(false);
  });
});
