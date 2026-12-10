import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { SettingsView, WorkspaceJson } from "../../clients/app/shellApi";
import { ShellApiError } from "../../clients/app/shellApi";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import {
  capabilitiesFixture,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import { VaultAutoSwitch } from "./VaultAutoSwitch";

afterEach(cleanup);

const KEY = "bots.auto_vaults";
const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "11111111-1111-4111-8111-111111111100";

function settingsOf(ids: readonly string[], over: Partial<SettingsView> = {}): SettingsView {
  const base = settingsFixture();
  return { ...base, effective: { ...base.effective, [KEY]: JSON.stringify(ids) }, ...over };
}

function setup(
  row: Partial<WorkspaceJson> = {},
  settings: SettingsView | null = settingsOf([]),
  chatOnly = false,
) {
  const active = workspaceFixture({ workspace_id: ID, name: "Active", ...row });
  const capabilities = capabilitiesFixture({
    workspace: {
      chat_only: chatOnly,
      active: {
        id: ID,
        kind: "vault",
        name: "Active",
        policy: active.policy as "ordinary",
        layout: "unknown",
        source: "created",
        aliased: false,
        root_available: true,
      },
    },
  });
  const snapshot: ShellSnapshot = {
    capabilities,
    capabilitiesStatus: "ready",
    settings,
    settingsStatus: settings === null ? "unavailable" : "ready",
    workspaces: { ...listingFixture([active]), chat_only: chatOnly },
    workspacesStatus: "ready",
    errors: { capabilities: "", settings: "", workspaces: "" },
    recovery: false,
    checkRunning: null,
  };
  const store = { patch: vi.fn(async () => ({})) } as unknown as ShellStore & {
    patch: ReturnType<typeof vi.fn>;
  };
  render(<VaultAutoSwitch store={store} snapshot={snapshot} />);
  return store;
}

const toggle = () => screen.getByRole("switch", { name: "Bots work on their own" });

test("switching on writes the sorted ids with this vault added", async () => {
  const store = setup({}, settingsOf([`${OTHER}`, "zzz"]));
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle());
  await waitFor(() =>
    expect(store.patch).toHaveBeenCalledWith({ [KEY]: JSON.stringify([OTHER, ID, "zzz"].sort()) }),
  );
});

test("switching off drops only this vault", () => {
  const store = setup({}, settingsOf([ID, OTHER]));
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle());
  expect(store.patch).toHaveBeenCalledWith({ [KEY]: JSON.stringify([OTHER]) });
});

test("read-only or missing settings disable it with the read-only reason", () => {
  for (const settings of [settingsOf([], { read_only: true }), null]) {
    const store = setup({}, settings);
    expect(toggle().getAttribute("aria-disabled")).toBe("true");
    expect(toggle().getAttribute("title")).toBe(
      "Settings are read-only; see the recovery guidance.",
    );
    fireEvent.click(toggle());
    expect(store.patch).not.toHaveBeenCalled();
    cleanup();
  }
});

test("an ineligible vault can't be switched on and says why", () => {
  const cases: Partial<WorkspaceJson>[] = [
    { persistent: false },
    { policy: "existing_readonly" },
    { bootstrap: "pending" },
  ];
  for (const row of cases) {
    const store = setup(row);
    expect(toggle().getAttribute("aria-disabled")).toBe("true");
    expect(toggle().getAttribute("title")).toBe("Only the open, saved vault can switch this on.");
    fireEvent.click(toggle());
    expect(store.patch).not.toHaveBeenCalled();
    cleanup();
  }
  setup({}, settingsOf([]), true);
  expect(toggle().getAttribute("aria-disabled")).toBe("true");
});

test("switching off stays allowed while the vault is ineligible", () => {
  const store = setup({ persistent: false }, settingsOf([ID]));
  expect(toggle().getAttribute("aria-disabled")).toBe("false");
  fireEvent.click(toggle());
  expect(store.patch).toHaveBeenCalledWith({ [KEY]: JSON.stringify([]) });
});

test("a failed write shows its error", async () => {
  const store = setup();
  store.patch.mockRejectedValue(new ShellApiError(0, "unavailable"));
  fireEvent.click(toggle());
  expect(await screen.findByRole("alert")).toBeTruthy();
});
