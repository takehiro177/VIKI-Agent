/** VaultPage's own page-level tests: composition of its parts, the read-failure states and the
 * quiet Refresh. Each part's own mechanics (VaultCard, OtherVaults) have their own test files;
 * the account selects are in VaultPage.accounts.unit.test.tsx. A project's trust, sharing and
 * removal live on its page in Projects, not here. */
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Capabilities, SettingsView, WorkspacesListing } from "../../clients/app/shellApi";
import type { CommandArg, CommandId } from "../../commands";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import {
  capabilitiesFixture,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import { VaultPage } from "./VaultPage";

afterEach(cleanup);

function snapshotFixture(
  capabilities: Capabilities,
  workspaces: WorkspacesListing | null,
  settings: SettingsView | null = settingsFixture(),
): ShellSnapshot {
  return {
    capabilities,
    capabilitiesStatus: "ready",
    settings,
    settingsStatus: settings === null ? "unavailable" : "ready",
    workspaces,
    workspacesStatus: workspaces === null ? "unavailable" : "ready",
    errors: { capabilities: "", settings: "", workspaces: "" },
    recovery: false,
    checkRunning: null,
  };
}

function fakeStore(
  snapshot: ShellSnapshot = snapshotFixture(capabilitiesFixture(), listingFixture([])),
): ShellStore {
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    refreshCapabilities: vi.fn(async () => {}),
    refreshSettings: vi.fn(async () => {}),
    refreshWorkspaces: vi.fn(async () => {}),
    rereadWorkspaces: vi.fn(async () => {}),
    patch: vi.fn(async () => ({ ...settingsFixture(), command_id: "cmd", replayed: false })),
    adoptSettings: vi.fn(),
    runCheck: vi.fn(async () => {
      throw new Error("not used by VaultPage");
    }),
    afterMutation: vi.fn(async () => {}),
    start: vi.fn(),
    stop: vi.fn(),
  };
}

const onCommand = vi.fn() as (id: CommandId, arg?: CommandArg) => void;

function activeCapabilities(id: string, name: string, policy = "ordinary"): Capabilities {
  return capabilitiesFixture({
    workspace: {
      chat_only: false,
      active: {
        id,
        kind: "vault",
        name,
        policy: policy as "ordinary",
        layout: "unknown",
        source: "created",
        aliased: false,
        root_available: true,
      },
    },
  });
}

test("renders its parts in order: title, lead, vault card, other vaults; no project parts", () => {
  const ACTIVE_ID = "11111111-1111-4111-8111-111111111111";
  const OTHER_ID = "11111111-1111-4111-8111-111111111112";
  const CODE_ID = "44444444-4444-4444-8444-444444444444";
  const active = workspaceFixture({ workspace_id: ACTIVE_ID, name: "Active vault" });
  const other = workspaceFixture({ workspace_id: OTHER_ID, name: "Other vault" });
  const code = workspaceFixture({
    workspace_id: CODE_ID,
    kind: "code",
    name: "Code project",
    policy: "existing_readonly",
  });
  const { container } = render(
    <VaultPage
      api={fakeShellApi()}
      store={fakeStore()}
      snapshot={snapshotFixture(
        activeCapabilities(ACTIVE_ID, active.name),
        listingFixture([active, other, code]),
      )}
      onCommand={onCommand}
    />,
  );
  const text = container.textContent ?? "";
  const order = [
    "Vault",
    "Your vault holds your notes and is where chats start. A project's trust, sharing and Claude account are on its page in Projects.",
    "Active vault",
    "Other vault",
  ];
  let last = -1;
  for (const needle of order) {
    const at = text.indexOf(needle);
    expect(at, `"${needle}" should appear, after position ${last}`).toBeGreaterThan(last);
    last = at;
  }
  expect(screen.getByRole("heading", { level: 2 }).textContent).toBe("Vault");
  // A project is not listed, ticked, added or removed here (AC-1).
  expect(text).not.toContain("Code project");
  expect(screen.queryByRole("checkbox")).toBeNull();
  expect(screen.queryByRole("button", { name: /Add/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /Trust/ })).toBeNull();
});

test("a failed first read shows the status line in place of the content", () => {
  const capabilities = capabilitiesFixture({ workspace: { chat_only: true } });
  const snapshot: ShellSnapshot = {
    ...snapshotFixture(capabilities, null),
    workspacesStatus: "error",
    errors: { capabilities: "", settings: "", workspaces: "unavailable" },
  };
  render(
    <VaultPage
      api={fakeShellApi()}
      store={fakeStore()}
      snapshot={snapshot}
      onCommand={onCommand}
    />,
  );
  expect(screen.getByRole("status").textContent).toContain("The operation could not be completed.");
  expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  expect(screen.queryByText("Other vaults:")).toBeNull();
  expect(screen.queryByText("Your vault · chats start here")).toBeNull();
});

test("a failed refresh keeps the stale content and the status line beside it; Refresh re-reads both kinds", () => {
  const workspace = workspaceFixture();
  const listing = listingFixture([workspace]);
  const store = fakeStore();
  const snapshot: ShellSnapshot = {
    ...snapshotFixture(activeCapabilities(workspace.workspace_id, workspace.name), listing),
    workspacesStatus: "error",
    errors: { capabilities: "", settings: "", workspaces: "network_error" },
  };
  render(
    <VaultPage api={fakeShellApi()} store={store} snapshot={snapshot} onCommand={onCommand} />,
  );
  expect(screen.getByRole("status").textContent).toContain("The server could not be reached.");
  expect(screen.getByText(workspace.name)).toBeTruthy();
  // The failure line offers its own Refresh; the quiet foot-of-page one stays away then.
  expect(screen.getAllByRole("button", { name: "Refresh" })).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(store.afterMutation).toHaveBeenCalledWith(["capabilities", "workspaces"]);
});

test('a stale errors.workspaces code stays silent while a retry is only "loading"', () => {
  const listing = listingFixture([workspaceFixture()]);
  const capabilities = capabilitiesFixture({ workspace: { chat_only: false } });
  const snapshot: ShellSnapshot = {
    ...snapshotFixture(capabilities, listing),
    workspacesStatus: "loading",
    errors: { capabilities: "", settings: "", workspaces: "unavailable" },
  };
  render(
    <VaultPage
      api={fakeShellApi()}
      store={fakeStore()}
      snapshot={snapshot}
      onCommand={onCommand}
    />,
  );
  expect(screen.queryByText("The operation could not be completed.")).toBeNull();
  // The quiet foot-of-page Refresh shows whenever there is data and the read has not
  // failed outright: true here even mid-retry, unlike the (absent) failure banner above.
  expect(screen.getByRole("button", { name: "Refresh" })).toBeTruthy();
  expect(screen.getByText("My notes")).toBeTruthy();
});

test("a quiet Refresh re-reads once the page has data, even without a failure", () => {
  const listing = listingFixture([workspaceFixture()]);
  const capabilities = capabilitiesFixture({ workspace: { chat_only: true } });
  const store = fakeStore();
  render(
    <VaultPage
      api={fakeShellApi()}
      store={store}
      snapshot={snapshotFixture(capabilities, listing)}
      onCommand={onCommand}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  expect(store.afterMutation).toHaveBeenCalledWith(["capabilities", "workspaces"]);
});

test("every button this page renders carries a styled variant or is a settings-pill", () => {
  const ACTIVE_ID = "11111111-1111-4111-8111-111111111111";
  const OTHER_ID = "11111111-1111-4111-8111-111111111112";
  const active = workspaceFixture({ workspace_id: ACTIVE_ID, name: "Active vault" });
  const other = workspaceFixture({ workspace_id: OTHER_ID, name: "Other vault" });
  const { container } = render(
    <VaultPage
      api={fakeShellApi()}
      store={fakeStore()}
      snapshot={snapshotFixture(
        activeCapabilities(ACTIVE_ID, active.name),
        listingFixture([active, other]),
      )}
      onCommand={onCommand}
    />,
  );
  const buttons = Array.from(container.querySelectorAll("button"));
  // Vault card (3) + Other vaults' two Use buttons + the foot Refresh, at minimum.
  expect(buttons.length).toBeGreaterThan(4);
  for (const button of buttons) {
    const classes = button.className.split(/\s+/).filter(Boolean);
    const isPill = classes.includes("settings-pill");
    const isBtnVariant =
      classes.includes("btn") &&
      (classes.includes("go") || classes.includes("alt") || classes.includes("txt"));
    expect(isPill || isBtnVariant).toBe(true);
  }
});
