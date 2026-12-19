import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { settingsFixture } from "../../testShell";
import { CodexBotFields, useBotAgents } from "./BotAgent";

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
        "bots.codex_models": {
          scope: "app",
          applies: "next_session",
          kind: "string",
          default: "{}",
          personal: true,
          allowed: null,
        },
        [key]: {
          scope: "app",
          applies: "next_session",
          kind: "string",
          default: "[]",
          personal: true,
          allowed: null,
        },
      },
      effective: { [key]: value, "bots.codex_models": "{}" },
      read_only: readOnly,
    },
  );
  let latest = { settings } as ShellSnapshot;
  const patch = vi.fn().mockResolvedValue(undefined);
  const refreshSettings = vi.fn();
  const store = { getSnapshot: () => latest, patch, refreshSettings } as unknown as ShellStore;
  const { result, rerender } = renderHook(() => useBotAgents(store, latest, account, vi.fn()));
  return {
    result,
    rerender,
    patch,
    refreshSettings,
    update(ids: string[], choices = "{}") {
      latest = {
        ...latest,
        settings: {
          ...settings,
          effective: { [key]: JSON.stringify(ids), "bots.codex_models": choices },
        },
      };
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

test("model changes keep other Bots, clear defaults and refuse stale agent changes", async () => {
  const { result, rerender, update, patch } = setup('["mine"]');
  const other = { other: { model: "a", effort: null } };
  update(["mine", "other"], JSON.stringify(other));
  await act(async () => result.current?.chooseModel?.("mine", { model: "b", effort: "low" }));
  expect(JSON.parse(patch.mock.calls[0]?.[0]["bots.codex_models"] ?? "{}")).toEqual({
    ...other,
    mine: { model: "b", effort: "low" },
  });
  update(["mine"], JSON.stringify({ ...other, mine: { model: "b", effort: "low" } }));
  rerender();
  await act(async () => result.current?.chooseModel?.("mine", null));
  expect(patch).toHaveBeenLastCalledWith({ "bots.codex_models": JSON.stringify(other) });
  update([]);
  await act(async () => result.current?.chooseModel?.("mine", { model: "c", effort: null }));
  expect(patch).toHaveBeenCalledTimes(2);
});

test("a stale level edit cannot overwrite a newer model for the same Bot", async () => {
  const { result, update, patch, refreshSettings } = setup('["mine"]');
  update(["mine"], JSON.stringify({ mine: { model: "new", effort: "high" } }));
  await act(async () => result.current?.chooseModel?.("mine", { model: "old", effort: "low" }));
  expect(patch).not.toHaveBeenCalled();
  expect(refreshSettings).toHaveBeenCalledTimes(1);
  expect(result.current?.failed).toBe("mine");
});

test("a level pins the account default, and unavailable choices remain visible until changed", () => {
  const chooseModel = vi.fn();
  const bot = {
    ids: ["mine"],
    writable: true,
    pending: null,
    failed: null,
    account: {
      ...account,
      status: {
        state: "ready" as const,
        login_pending: false,
        models: [
          {
            value: "current",
            label: "Current",
            description: "",
            reasoning_efforts: ["low", "high"],
            default_reasoning_effort: "low",
            is_default: true,
          },
        ],
      },
    },
    choose: vi.fn(),
    chooseModel,
    openProviders: vi.fn(),
  };
  const fields = (codexModels: Map<string, { model: string; effort: string | null }> | null) => (
    <dl>
      <CodexBotFields agents={{ ...bot, codexModels }} id="mine" name="Helper" />
    </dl>
  );
  const { rerender } = render(fields(new Map()));
  const model = screen.getByRole<HTMLSelectElement>("combobox", { name: "Model for Helper" });
  const effort = screen.getByRole<HTMLSelectElement>("combobox", {
    name: "Thinking level for Helper",
  });
  expect(model.value).toBe("");
  expect(Array.from(effort.options, (option) => option.label)).toEqual([
    "Model default (Low)",
    "Low",
    "High",
  ]);
  fireEvent.change(effort, { target: { value: "high" } });
  expect(chooseModel).toHaveBeenCalledWith("mine", { model: "current", effort: "high" });
  rerender(fields(new Map([["mine", { model: "current", effort: "retired" }]])));
  expect(effort.value).toBe("retired");
  expect(screen.getByRole("alert").textContent).toContain("supported thinking level");
  rerender(fields(new Map([["mine", { model: "previous", effort: "high" }]])));
  expect(effort.disabled).toBe(true);
  expect(model.value).toBe("previous");
  expect(screen.getByRole("alert").textContent).toContain("available model");
  fireEvent.change(model, { target: { value: "" } });
  expect(chooseModel).toHaveBeenLastCalledWith("mine", null);
  rerender(fields(null));
  expect(model.disabled).toBe(true);
  expect(effort.disabled).toBe(true);
  expect(screen.getByRole("alert").textContent).toContain("saved models");
});
