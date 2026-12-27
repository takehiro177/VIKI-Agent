/**
 * The launch cover's error path: what the boot and React's root hand it is reported, not only
 * shown. The app itself is replaced by a `mountApp` that keeps that handler.
 */
import { act } from "@testing-library/react";
import { expect, test, vi } from "vitest";

const boot = vi.hoisted(() => ({ fail: undefined as ((error: unknown) => void) | undefined }));
vi.mock("./main", () => ({
  mountApp: (
    _root: HTMLElement,
    _onLaunchChange: unknown,
    _onLaunchAppearance: unknown,
    onUncaughtError: (error: unknown) => void,
  ) => {
    boot.fail = onUncaughtError;
  },
}));

test("an error before the cover is gone is reported as well as shown", async () => {
  document.body.innerHTML = '<div id="launch"></div><div id="root" inert></div>';
  const report = vi.fn();
  vi.stubGlobal("reportError", report);
  // The cover is mounted only once its stylesheet is seen to have taken effect.
  vi.spyOn(window, "getComputedStyle").mockReturnValue({
    position: "fixed",
  } as CSSStyleDeclaration);
  await act(async () => {
    await import("./launch");
  });
  await vi.waitFor(() => expect(boot.fail).toBeDefined(), { timeout: 30_000 });
  const error = new Error("first paint");

  await act(async () => boot.fail?.(error));

  expect(report).toHaveBeenCalledWith(error);
  expect(document.getElementById("launch")?.textContent).toContain("VIKI Agent couldn't open.");
});
