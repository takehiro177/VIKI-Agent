// @vitest-environment node
import { expect, test, vi } from "vitest";
import { createModePicks } from "./modePicks";

test("mode picks serialize per chat and Send waits for the newest pick", async () => {
  const picks = createModePicks();
  const first = Promise.withResolvers<boolean>();
  const second = Promise.withResolvers<boolean>();
  const next = vi.fn(() => second.promise);
  expect(picks.wait("a")).toBeNull();
  picks.start("a", () => first.promise);
  const initial = picks.wait("a");
  picks.start("a", next);
  const last = picks.wait("a");
  expect(last).not.toBe(initial);
  picks.start("b", async () => true);
  expect(await picks.wait("b")).toBe(true);
  expect(picks.wait("b")).toBeNull();
  expect(next).not.toHaveBeenCalled();
  first.resolve(false);
  expect(await initial).toBe(false);
  expect(next).toHaveBeenCalledOnce();
  expect(picks.wait("a")).toBe(last);
  second.resolve(true);
  expect(await last).toBe(true);
  expect(picks.wait("a")).toBeNull();
});

test("a failed control request refuses its waiting send and clears the pending pick", async () => {
  const picks = createModePicks();
  picks.start("a", async () => {
    throw new Error("disconnected");
  });
  expect(await picks.wait("a")).toBe(false);
  expect(picks.wait("a")).toBeNull();
});
