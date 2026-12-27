/** Settings › Vault's "Claude account per vault" selects: shown while this launch runs an extra
 * account or a vault's pick names one that is gone, one per registered vault (a project's own
 * pick is on its page in Projects), writing `workspace:<id>` into the picks map and removing it
 * again for Default. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Capabilities, SettingsView } from "../../clients/app/shellApi";
import { ShellApiError } from "../../clients/app/shellApi";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import {
  capabilitiesFixture,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import { PICKS_KEY } from "./claudeAccounts";
import { VaultPage } from "./VaultPage";

afterEach(cleanup);

const WORK = "11111111-1111-4111-8111-111111111111";
const GONE = "99999999-9999-4999-8999-999999999999";
const VAULT_ID = "22222222-2222-4222-8222-222222222222";
const SECOND_ID = "33333333-3333-4333-8333-333333333333";
const CODE_ID = "44444444-4444-4444-8444-444444444444";

const WITH_ACCOUNTS = capabilitiesFixture({
  provider: {
    accounts: [
      { id: "default", label: null, folder_exists: true },
      { id: WORK, label: "Work", folder_exists: true },
    ],
  },
});

function withPicks(picks: Record<string, string>): SettingsView {
  const base = settingsFixture();
  return { ...base, effective: { ...base.effective, [PICKS_KEY]: JSON.stringify(picks) } };
}

function renderPage(capabilities: Capabilities, settings: SettingsView) {
  const listing = listingFixture([
    workspaceFixture({ workspace_id: VAULT_ID, name: "Notes" }),
    workspaceFixture({ workspace_id: SECOND_ID, name: "Archive" }),
    workspaceFixture({ workspace_id: CODE_ID, kind: "code", name: "Project" }),
  ]);
  let current = settings;
  const snapshot = (): ShellSnapshot => ({
    capabilities,
    capabilitiesStatus: "ready",
    settings: current,
    settingsStatus: "ready",
    workspaces: listing,
    workspacesStatus: "ready",
    errors: { capabilities: "", settings: "", workspaces: "" },
    recovery: false,
    checkRunning: null,
  });
  const patch = vi.fn(async (changes: Record<string, unknown>) => {
    current = { ...current, effective: { ...current.effective, ...changes } };
    return { ...current, command_id: "cmd", replayed: false };
  });
  const store = {
    getSnapshot: snapshot,
    subscribe: () => () => {},
    patch,
    afterMutation: vi.fn(async () => {}),
    refreshWorkspaces: vi.fn(async () => {}),
  } as unknown as ShellStore;
  const view = render(
    <VaultPage api={fakeShellApi()} store={store} snapshot={snapshot()} onCommand={vi.fn()} />,
  );
  return { patch, view };
}

test("no extra account this launch: no account selects", () => {
  renderPage(capabilitiesFixture(), withPicks({}));
  expect(screen.queryByText("Claude account per vault")).toBeNull();
  expect(screen.queryByRole("combobox")).toBeNull();
});

test("a vault's pick is written under its workspace id, and Default removes it", async () => {
  const { patch } = renderPage(WITH_ACCOUNTS, withPicks({ "bot:x": WORK }));
  expect(screen.getByRole("heading", { name: "Claude account per vault" })).toBeTruthy();
  const notes = screen.getByRole("combobox", { name: "Notes" }) as HTMLSelectElement;
  expect(notes.value).toBe("default");
  expect([...notes.options].map((option) => option.text)).toEqual([
    "Default (this computer's Claude Code home)",
    "Work",
  ]);
  await act(async () => {
    fireEvent.change(notes, { target: { value: WORK } });
  });
  expect(patch).toHaveBeenLastCalledWith({
    [PICKS_KEY]: JSON.stringify({ "bot:x": WORK, [`workspace:${VAULT_ID}`]: WORK }),
  });
  expect(screen.getByText("Saved").getAttribute("role")).toBe("status");

  await act(async () => {
    fireEvent.change(notes, { target: { value: "default" } });
  });
  expect(patch).toHaveBeenLastCalledWith({ [PICKS_KEY]: JSON.stringify({ "bot:x": WORK }) });
});

test("no extra account this launch: only a vault whose pick is gone keeps its select", async () => {
  const picks = { [`workspace:${VAULT_ID}`]: GONE, [`workspace:${CODE_ID}`]: GONE };
  const { patch } = renderPage(capabilitiesFixture(), withPicks(picks));
  expect(screen.getByRole("heading", { name: "Claude account per vault" })).toBeTruthy();
  const select = screen.getByRole("combobox") as HTMLSelectElement;
  expect(select).toBe(screen.getByRole("combobox", { name: "Notes" }));
  expect(select.selectedOptions[0]?.text).toBe("An account that is no longer set up");
  await act(async () => {
    fireEvent.change(select, { target: { value: "default" } });
  });
  expect(patch).toHaveBeenLastCalledWith({
    [PICKS_KEY]: JSON.stringify({ [`workspace:${CODE_ID}`]: GONE }),
  });
});

test("a gone pick of a project alone shows no account section for the vaults", () => {
  renderPage(capabilitiesFixture(), withPicks({ [`workspace:${CODE_ID}`]: GONE }));
  expect(screen.queryByText("Claude account per vault")).toBeNull();
});

test("one select per vault and none for a project", () => {
  renderPage(WITH_ACCOUNTS, withPicks({}));
  expect(screen.getByRole("combobox", { name: "Notes" })).toBeTruthy();
  expect(screen.getByRole("combobox", { name: "Archive" })).toBeTruthy();
  expect(screen.queryByRole("combobox", { name: "Project" })).toBeNull();
  expect(screen.getAllByRole("combobox")).toHaveLength(2);
});

test("a pick naming an account that is gone stays selected, labelled as gone", () => {
  renderPage(WITH_ACCOUNTS, withPicks({ [`workspace:${VAULT_ID}`]: GONE }));
  const notes = screen.getByRole("combobox", { name: "Notes" }) as HTMLSelectElement;
  expect(notes.value).toBe(GONE);
  expect(notes.selectedOptions[0]?.text).toBe("An account that is no longer set up");
});

test("a refused write says why", async () => {
  const { patch } = renderPage(WITH_ACCOUNTS, withPicks({}));
  patch.mockRejectedValueOnce(new ShellApiError(409, "read_only"));
  await act(async () => {
    fireEvent.change(screen.getByRole("combobox", { name: "Notes" }), { target: { value: WORK } });
  });
  expect(screen.getByRole("alert").textContent).toBe(
    "Settings are read-only; see the recovery guidance.",
  );
});
