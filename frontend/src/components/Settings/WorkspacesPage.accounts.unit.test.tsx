/** Workspaces and Vault's "Claude account per folder" selects: shown only while this launch runs
 * an extra account, one per registered folder, writing `workspace:<id>` into the picks map and
 * removing it again for Default. */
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
import { WorkspacesPage } from "./WorkspacesPage";

afterEach(cleanup);

const WORK = "11111111-1111-4111-8111-111111111111";
const GONE = "99999999-9999-4999-8999-999999999999";
const VAULT_ID = "22222222-2222-4222-8222-222222222222";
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
    <WorkspacesPage api={fakeShellApi()} store={store} snapshot={snapshot()} onCommand={vi.fn()} />,
  );
  return { patch, view };
}

test("no extra account this launch: no account selects", () => {
  renderPage(capabilitiesFixture(), withPicks({}));
  expect(screen.queryByText("Claude account per folder")).toBeNull();
});

test("a folder's pick is written under its workspace id, and Default removes it", async () => {
  const { patch } = renderPage(WITH_ACCOUNTS, withPicks({ "bot:x": WORK }));
  expect(screen.getByRole("heading", { name: "Claude account per folder" })).toBeTruthy();
  const project = screen.getByRole("combobox", { name: "Project" }) as HTMLSelectElement;
  expect(project.value).toBe("default");
  expect([...project.options].map((option) => option.text)).toEqual([
    "Default (this computer's Claude Code home)",
    "Work",
  ]);
  await act(async () => {
    fireEvent.change(project, { target: { value: WORK } });
  });
  expect(patch).toHaveBeenLastCalledWith({
    [PICKS_KEY]: JSON.stringify({ "bot:x": WORK, [`workspace:${CODE_ID}`]: WORK }),
  });
  expect(screen.getByText("Saved").getAttribute("role")).toBe("status");

  await act(async () => {
    fireEvent.change(project, { target: { value: "default" } });
  });
  expect(patch).toHaveBeenLastCalledWith({ [PICKS_KEY]: JSON.stringify({ "bot:x": WORK }) });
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
