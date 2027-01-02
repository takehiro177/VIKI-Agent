import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { CHAT_CAPABILITIES, type ChatAgent } from "../../state/chatAgents";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { settingsFixture } from "../../testShell";
import {
  AgentBotFields,
  BotAgentSelect,
  type BotAgents,
  botAgentOf,
  botsRunOn,
  useBotAgents,
} from "./BotAgent";

const claudeMode = CHAT_CAPABILITIES.claude.botMode;
afterEach(() => {
  Object.assign(CHAT_CAPABILITIES.claude, { botMode: claudeMode });
  cleanup();
});

const key = "bots.agents";
const account = {
  status: null,
  busy: false,
  error: null,
  check: vi.fn(),
  signIn: vi.fn(),
  cancel: vi.fn(),
};

function setup(
  value: string,
  readOnly = false,
  accounts: BotAgents["accounts"] = { codex: account },
) {
  const settings = settingsFixture(
    {},
    {
      keys: {
        "bots.agent_models": {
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
          default: "{}",
          personal: true,
          allowed: null,
        },
      },
      effective: { [key]: value, "bots.agent_models": "{}" },
      read_only: readOnly,
    },
  );
  let latest = { settings } as ShellSnapshot;
  const patch = vi.fn().mockResolvedValue(undefined);
  const refreshSettings = vi.fn();
  const store = { getSnapshot: () => latest, patch, refreshSettings } as unknown as ShellStore;
  const { result, rerender } = renderHook(() => useBotAgents(store, latest, accounts, vi.fn()));
  return {
    result,
    rerender,
    patch,
    refreshSettings,
    snapshot: () => latest,
    update(picked: Record<string, ChatAgent>, choices = "{}") {
      latest = {
        ...latest,
        settings: {
          ...settings,
          effective: { [key]: JSON.stringify(picked), "bots.agent_models": choices },
        },
      };
    },
  };
}

test("a Copilot account alone does not offer a Bot agent picker", () => {
  expect(setup("{}", false, { copilot: account }).result.current).toBeNull();
});

test("the picker omits an agent without profiles or a Bot mode", () => {
  const { result } = setup("{}", false, { codex: account, copilot: account });
  if (!result.current) throw new Error("missing picker");
  render(<BotAgentSelect agents={result.current} id="mine" name="Helper" />);
  expect(screen.getByRole("option", { name: "Claude Code" })).toBeTruthy();
  expect(screen.getByRole("option", { name: "Codex" })).toBeTruthy();
  expect(screen.queryByRole("option", { name: "GitHub Copilot" })).toBeNull();
});

test("an unavailable agent stays visible with a way back to Claude Code", async () => {
  const { result, patch, snapshot } = setup('{"mine":"codex"}', false, {});
  if (!result.current) throw new Error("missing picker");
  expect(botAgentOf(snapshot(), "mine")).toBe("codex");
  expect(botAgentOf(snapshot(), "other")).toBe("claude");
  render(<BotAgentSelect agents={result.current} id="mine" name="Helper" />);
  expect(screen.getByRole<HTMLOptionElement>("option", { name: "Codex" }).disabled).toBe(true);
  await act(async () => result.current?.choose("mine", "claude"));
  expect(patch).toHaveBeenCalledWith({ [key]: "{}" });
});

test("an unreadable selection still watches the account", () => {
  const { snapshot, update } = setup("!unreadable");
  expect(botsRunOn(snapshot(), "codex")).toBe(true);
  expect(botAgentOf(snapshot(), "mine")).toBeNull();
  update({});
  expect(botsRunOn(snapshot(), "codex")).toBe(false);
  update({ mine: "codex" });
  expect(botsRunOn(snapshot(), "codex")).toBe(true);
});

test("choosing an agent and its model keeps the other agent's saved model", async () => {
  Object.assign(CHAT_CAPABILITIES.claude, { botMode: "auto" });
  const { result, patch, update, rerender } = setup("{}");
  const other = { claude: { model: "first", effort: "high" } };
  update({}, JSON.stringify({ mine: other }));
  rerender();
  await act(async () => result.current?.choose("mine", "codex"));
  expect(patch).toHaveBeenCalledWith({ [key]: '{"mine":"codex"}' });
  update({ mine: "codex" }, JSON.stringify({ mine: other }));
  rerender();
  const codex = { model: "second", effort: null };
  await act(async () => result.current?.chooseModel?.("mine", codex));
  expect(patch).toHaveBeenLastCalledWith({
    "bots.agent_models": JSON.stringify({ mine: { ...other, codex } }),
  });
  update({ mine: "codex" }, JSON.stringify({ mine: { ...other, codex } }));
  rerender();
  await act(async () => result.current?.chooseModel?.("mine", null));
  expect(patch).toHaveBeenLastCalledWith({ "bots.agent_models": JSON.stringify({ mine: other }) });
});

test("writes the selected Bot only and preserves later choices in other vaults", async () => {
  const { result, patch, update, rerender } = setup("{}");
  update({ other: "codex" });
  await act(async () => {
    await result.current?.choose("mine", "codex");
  });
  expect(patch).toHaveBeenCalledWith({ [key]: '{"mine":"codex","other":"codex"}' });
  update({ mine: "codex", other: "codex", third: "codex" });
  rerender();
  await act(async () => {
    await result.current?.choose("mine", "claude");
  });
  expect(patch).toHaveBeenLastCalledWith({ [key]: '{"other":"codex","third":"codex"}' });
});

test("a failed write refreshes the setting and reports the affected Bot only", async () => {
  const { result, patch, refreshSettings } = setup("{}");
  patch.mockRejectedValueOnce(new Error("conflict"));
  await act(async () => {
    await Promise.all([
      result.current?.choose("first", "codex"),
      result.current?.choose("second", "codex"),
    ]);
  });
  expect(patch).toHaveBeenCalledTimes(1);
  expect(refreshSettings).toHaveBeenCalledTimes(1);
  expect(result.current?.failed).toBe("first");
  expect(result.current?.pending).toBeNull();
  expect(result.current?.picked).toEqual(new Map());
  await act(async () => {
    await result.current?.choose("second", "codex");
  });
  expect(result.current?.failed).toBeNull();
});

test("unreadable and read-only settings block writes", async () => {
  for (const value of ["!unreadable", "[]", '{"mine":"unknown"}', "{}"]) {
    const { result, patch } = setup(value, value === "{}");
    expect(result.current?.writable).toBe(false);
    await act(async () => {
      await result.current?.choose("mine", "codex");
    });
    expect(patch).not.toHaveBeenCalled();
  }
});

test("model changes keep other Bots, clear defaults and refuse stale agent changes", async () => {
  const { result, rerender, update, patch } = setup('{"mine":"codex"}');
  const other = { other: { codex: { model: "a", effort: null } } };
  update({ mine: "codex", other: "codex" }, JSON.stringify(other));
  await act(async () => result.current?.chooseModel?.("mine", { model: "b", effort: "low" }));
  expect(JSON.parse(patch.mock.calls[0]?.[0]["bots.agent_models"] ?? "{}")).toEqual({
    ...other,
    mine: { codex: { model: "b", effort: "low" } },
  });
  update(
    { mine: "codex" },
    JSON.stringify({ ...other, mine: { codex: { model: "b", effort: "low" } } }),
  );
  rerender();
  await act(async () => result.current?.chooseModel?.("mine", null));
  expect(patch).toHaveBeenLastCalledWith({ "bots.agent_models": JSON.stringify(other) });
  update({});
  await act(async () => result.current?.chooseModel?.("mine", { model: "c", effort: null }));
  expect(patch).toHaveBeenCalledTimes(2);
});

test("a stale level edit cannot overwrite a newer model for the same Bot", async () => {
  const { result, update, patch, refreshSettings } = setup('{"mine":"codex"}');
  update({ mine: "codex" }, JSON.stringify({ mine: { codex: { model: "new", effort: "high" } } }));
  await act(async () => result.current?.chooseModel?.("mine", { model: "old", effort: "low" }));
  expect(patch).not.toHaveBeenCalled();
  expect(refreshSettings).toHaveBeenCalledTimes(1);
  expect(result.current?.failed).toBe("mine");
});

test("a level pins the account default, and unavailable choices remain visible until changed", () => {
  const chooseModel = vi.fn();
  const bot = {
    picked: new Map<string, ChatAgent>([["mine", "codex"]]),
    writable: true,
    pending: null,
    failed: null,
    accounts: {
      codex: {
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
    },
    choose: vi.fn(),
    chooseModel,
    openProviders: vi.fn(),
  };
  const fields = (models: NonNullable<BotAgents["models"]> | null) => (
    <dl>
      <AgentBotFields agent="codex" agents={{ ...bot, models }} id="mine" name="Helper" />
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
  rerender(fields(new Map([["mine", { codex: { model: "current", effort: "retired" } }]])));
  expect(effort.value).toBe("retired");
  expect(screen.getByRole("alert").textContent).toContain("supported thinking level");
  rerender(fields(new Map([["mine", { codex: { model: "previous", effort: "high" } }]])));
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
