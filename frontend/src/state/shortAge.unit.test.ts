// @vitest-environment node
import { expect, test } from "vitest";
import { shortAge } from "./shortAge";

test("shortAge picks the coarsest unit that stays under its limit", () => {
  expect(shortAge(0)).toBe("0s");
  expect(shortAge(59_999)).toBe("59s");
  expect(shortAge(60_000)).toBe("1m");
  expect(shortAge(59 * 60_000 + 59_000)).toBe("59m");
  expect(shortAge(60 * 60_000)).toBe("1h");
  expect(shortAge(47 * 3_600_000 + 3_599_000)).toBe("47h");
  expect(shortAge(48 * 3_600_000)).toBe("2d");
  expect(shortAge(5 * 86_400_000)).toBe("5d");
});

test("shortAge clamps a negative age to zero", () => {
  expect(shortAge(-5000)).toBe("0s");
});
