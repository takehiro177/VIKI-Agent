import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { settingsFixture } from "../../testShell";
import { useBotAgents } from "./BotAgent";

afterEach(cleanup);

const key = "bots.codex";
const account = {
  status: null,
  busy: false,
  error: null,
  check: vi.fn(),
  signIn: vi.fn(),
  cancel: vi.fn(),
};

function setup(value: string, readOnly = false) {
  const settings = settingsFixture(
    {},
    {
      keys: {
        [key]: {
          scope: "app",
          applies: "next_session",
          kind: "string",
          default: "[]",
          personal: true,
          allowed: null,
        },
      },
      effective: { [key]: value },
      read_only: readOnly,
    },
  );
  let latest = { settings } as ShellSnapshot;
  const patch = vi.fn().mockResolvedValue(undefined);
  const refreshSettings = vi.fn();
  const store = { getSnapshot: () => latest, patch, refreshSettings } as unknown as ShellStore;
  const { result } = renderHook(() =>
    useBotAgents(store, { settings } as ShellSnapshot, account, vi.fn()),
  );
  return {
    result,
    patch,
    refreshSettings,
    update(ids: string[]) {
      latest = { ...latest, settings: { ...settings, effective: { [key]: JSON.stringify(ids) } } };
    },
  };
}

test("writes the selected Bot only and preserves later choices in other vaults", async () => {
  const { result, patch, update } = setup("[]");
  update(["other"]);
  await act(async () => {
    await result.current?.choose("mine", true);
  });
  expect(patch).toHaveBeenCalledWith({ [key]: '["other","mine"]' });
  update(["mine", "other", "third"]);
  await act(async () => {
    await result.current?.choose("mine", false);
  });
  expect(patch).toHaveBeenLastCalledWith({ [key]: '["other","third"]' });
});

test("a failed write refreshes the setting and reports the affected Bot only", async () => {
  const { result, patch, refreshSettings } = setup("[]");
  patch.mockRejectedValueOnce(new Error("conflict"));
  await act(async () => {
    await Promise.all([
      result.current?.choose("first", true),
      result.current?.choose("second", true),
    ]);
  });
  expect(patch).toHaveBeenCalledTimes(1);
  expect(refreshSettings).toHaveBeenCalledTimes(1);
  expect(result.current?.failed).toBe("first");
  expect(result.current?.pending).toBeNull();
  expect(result.current?.ids).toEqual([]);
  await act(async () => {
    await result.current?.choose("second", true);
  });
  expect(result.current?.failed).toBeNull();
});

test("unreadable and read-only settings block writes", async () => {
  for (const value of ["!unreadable", "{}", "[]"]) {
    const { result, patch } = setup(value, value === "[]");
    expect(result.current?.writable).toBe(false);
    await act(async () => {
      await result.current?.choose("mine", true);
    });
    expect(patch).not.toHaveBeenCalled();
  }
});
