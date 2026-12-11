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

const KEY = "bots.manual_vaults";
const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "11111111-1111-4111-8111-111111111100";

/** Settings with the manual list stored as `ids`; `undefined` stores none, as a fresh install. */
function settingsOf(
  ids: readonly string[] | undefined,
  over: Partial<SettingsView> = {},
): SettingsView {
  const base = settingsFixture();
  const effective = { ...base.effective };
  if (ids !== undefined) effective[KEY] = JSON.stringify(ids);
  return { ...base, effective, ...over };
}

function setup(
  row: Partial<WorkspaceJson> = {},
  settings: SettingsView | null = settingsOf(undefined),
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

test("with no stored list the switch is on, and switching off writes this vault into it", async () => {
  const store = setup();
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(toggle().getAttribute("aria-disabled")).toBe("false");
  fireEvent.click(toggle());
  await waitFor(() => expect(store.patch).toHaveBeenCalledWith({ [KEY]: JSON.stringify([ID]) }));
});

test("switching off writes the sorted ids with this vault added", async () => {
  const store = setup({}, settingsOf([`${OTHER}`, "zzz"]));
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  fireEvent.click(toggle());
  await waitFor(() =>
    expect(store.patch).toHaveBeenCalledWith({ [KEY]: JSON.stringify([OTHER, ID, "zzz"].sort()) }),
  );
});

test("switching on drops only this vault", () => {
  const store = setup({}, settingsOf([ID, OTHER]));
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  fireEvent.click(toggle());
  expect(store.patch).toHaveBeenCalledWith({ [KEY]: JSON.stringify([OTHER]) });
});

test("read-only or missing settings show it off and disable it with the read-only reason", () => {
  for (const settings of [
    settingsOf([], { read_only: true }),
    settingsOf(undefined, { read_only: true }),
    null,
  ]) {
    const store = setup({}, settings);
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(toggle().getAttribute("aria-disabled")).toBe("true");
    expect(toggle().getAttribute("title")).toBe(
      "Settings are read-only; see the recovery guidance.",
    );
    fireEvent.click(toggle());
    expect(store.patch).not.toHaveBeenCalled();
    cleanup();
  }
});

test("an unreadable stored list shows it off, and switching on replaces the list", () => {
  const base = settingsFixture();
  for (const raw of ["!unreadable", "{}", "not json"]) {
    const store = setup({}, { ...base, effective: { ...base.effective, [KEY]: raw } });
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(toggle().getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(toggle());
    expect(store.patch).toHaveBeenCalledWith({ [KEY]: "[]" });
    cleanup();
  }
});

test("a vault opened from an existing folder (bootstrap none) can be switched", () => {
  const store = setup({ bootstrap: "none" });
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(toggle().getAttribute("aria-disabled")).toBe("false");
  fireEvent.click(toggle());
  expect(store.patch).toHaveBeenCalledWith({ [KEY]: JSON.stringify([ID]) });
});

test("an ineligible vault shows the switch off, disabled, and says why", () => {
  const cases: Partial<WorkspaceJson>[] = [
    { persistent: false },
    { policy: "existing_readonly" },
    { bootstrap: "pending" },
  ];
  for (const row of cases) {
    const store = setup(row);
    expect(toggle().getAttribute("aria-checked")).toBe("false");
    expect(toggle().getAttribute("aria-disabled")).toBe("true");
    expect(toggle().getAttribute("title")).toBe("Only the open, saved vault can switch this on.");
    fireEvent.click(toggle());
    expect(store.patch).not.toHaveBeenCalled();
    cleanup();
  }
  setup({}, settingsOf([]), true);
  expect(toggle().getAttribute("aria-disabled")).toBe("true");
});

test("a failed write shows its error", async () => {
  const store = setup();
  store.patch.mockRejectedValue(new ShellApiError(0, "unavailable"));
  fireEvent.click(toggle());
  expect(await screen.findByRole("alert")).toBeTruthy();
});
