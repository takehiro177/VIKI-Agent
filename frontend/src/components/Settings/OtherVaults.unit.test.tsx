import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { Capabilities, WorkspacesListing } from "../../clients/app/shellApi";
import { ShellApiError } from "../../clients/app/shellApi";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import {
  capabilitiesFixture,
  fakeShellApi,
  listingFixture,
  workspaceFixture,
} from "../../testShell";
import { OtherVaults } from "./OtherVaults";

afterEach(cleanup);

function snapshotFixture(
  capabilities: Capabilities,
  workspaces: WorkspacesListing | null,
  overrides: Partial<ShellSnapshot> = {},
): ShellSnapshot {
  return {
    capabilities,
    capabilitiesStatus: "ready",
    settings: null,
    settingsStatus: "unavailable",
    workspaces,
    workspacesStatus: workspaces === null ? "unavailable" : "ready",
    errors: { capabilities: "", settings: "", workspaces: "" },
    recovery: false,
    checkRunning: null,
    ...overrides,
  };
}

function fakeStore(): ShellStore {
  return {
    getSnapshot: () => {
      throw new Error("not used by OtherVaults");
    },
    subscribe: () => () => {},
    refreshCapabilities: vi.fn(async () => {}),
    refreshSettings: vi.fn(async () => {}),
    refreshWorkspaces: vi.fn(async () => {}),
    rereadWorkspaces: vi.fn(async () => {}),
    patch: vi.fn(async () => {
      throw new Error("not used by OtherVaults");
    }),
    adoptSettings: vi.fn(),
    runCheck: vi.fn(async () => {
      throw new Error("not used by OtherVaults");
    }),
    afterMutation: vi.fn(async () => {}),
    start: vi.fn(),
    stop: vi.fn(),
  };
}

test("Use this vault shows switch progress", async () => {
  const workspace = workspaceFixture({ name: "My notes" });
  const listing = listingFixture([workspace]);
  const capabilities = capabilitiesFixture({ workspace: { chat_only: true } });
  const api = fakeShellApi({ workspaces: listing });
  render(
    <OtherVaults api={api} store={fakeStore()} snapshot={snapshotFixture(capabilities, listing)} />,
  );
  expect(screen.getByText("Other vaults:")).toBeTruthy();
  const row = screen.getByText("My notes").closest(".other-vault-row") as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: "Use this vault" }));
  await waitFor(() =>
    expect(
      screen.getByText("Selection saved. The change takes effect when VIKI Agent restarts."),
    ).toBeTruthy(),
  );
  const call = api.calls.find((c) => c.method === "selectWorkspace");
  expect(call?.args[1]).toBe(workspace.workspace_id);
  expect(screen.queryByText(/after a restart/)).toBeNull();
});

test("a 409 acknowledgement_required shows the checklist in that row, gates Use this folder, and the retry carries exactly the required items", async () => {
  const workspace = workspaceFixture({ name: "My notes" });
  const listing = listingFixture([workspace]);
  const capabilities = capabilitiesFixture({ workspace: { chat_only: true } });
  const api = fakeShellApi({ workspaces: listing });
  api.fail(
    "selectWorkspace",
    new ShellApiError(409, "acknowledgement_required", {
      extra: { required: ["hooks_present", "git_present"] },
    }),
  );
  // The fake's own `record` drops a third argument, so the retry's acknowledged list is
  // captured by wrapping the method directly.
  const originalSelect = api.selectWorkspace;
  const selectCalls: Array<[string, string | null, string[] | undefined]> = [];
  api.selectWorkspace = (id, workspaceId, acknowledged) => {
    selectCalls.push([id, workspaceId, acknowledged]);
    return originalSelect(id, workspaceId, acknowledged);
  };
  render(
    <OtherVaults api={api} store={fakeStore()} snapshot={snapshotFixture(capabilities, listing)} />,
  );
  const row = screen.getByText("My notes").closest(".other-vault-row") as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: "Use this vault" }));

  const use = await within(row).findByRole("button", { name: "Use this folder" });
  expect(use.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(within(row).getByLabelText(/Claude Code hooks/));
  expect(use.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(within(row).getByLabelText(/Git repository/));
  expect(use.getAttribute("aria-disabled")).toBe("false");

  fireEvent.click(use);
  await waitFor(() => expect(selectCalls).toHaveLength(2));
  expect(selectCalls[1]?.[2]).toEqual(["hooks_present", "git_present"]);
  await waitFor(() =>
    expect(
      within(row).getByText("Selection saved. The change takes effect when VIKI Agent restarts."),
    ).toBeTruthy(),
  );
});

test("a 409 acknowledgement_required carries the union across two rounds, so a newly-missing item never drops one already ticked (R3)", async () => {
  // The server names a *different* single missing item each round (a folder gaining a new
  // marker between one 409 and the retry, the reviewer's own failure scenario): a retry that
  // sent only the latest 409's `required` would alternate between the two forever and never
  // select, with no way back except leaving the page.
  const workspace = workspaceFixture({ name: "My notes" });
  const listing = listingFixture([workspace]);
  const capabilities = capabilitiesFixture({ workspace: { chat_only: true } });
  const api = fakeShellApi({ workspaces: listing });
  const originalSelect = api.selectWorkspace;
  const selectCalls: Array<[string, string | null, string[] | undefined]> = [];
  let attempt = 0;
  api.selectWorkspace = async (id, workspaceId, acknowledged) => {
    selectCalls.push([id, workspaceId, acknowledged]);
    attempt += 1;
    if (attempt === 1)
      throw new ShellApiError(409, "acknowledgement_required", {
        extra: { required: ["instructions_present"] },
      });
    if (attempt === 2)
      throw new ShellApiError(409, "acknowledgement_required", {
        extra: { required: ["claude_config_present"] },
      });
    return originalSelect(id, workspaceId, acknowledged);
  };
  render(
    <OtherVaults api={api} store={fakeStore()} snapshot={snapshotFixture(capabilities, listing)} />,
  );
  const row = screen.getByText("My notes").closest(".other-vault-row") as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: "Use this vault" }));

  const firstUse = await within(row).findByRole("button", { name: "Use this folder" });
  expect(within(row).getByRole("group").closest("p, span")).toBeNull();
  expect(firstUse.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(within(row).getByLabelText(/CLAUDE\.local\.md or AGENTS\.md/));
  expect(firstUse.getAttribute("aria-disabled")).toBe("false");
  fireEvent.click(firstUse);

  const secondUse = await waitFor(() => {
    const button = within(row).getByRole("button", { name: "Use this folder" });
    expect(button.getAttribute("aria-disabled")).toBe("true");
    return button;
  });
  fireEvent.click(within(row).getByLabelText(/Claude Code settings/));
  expect(secondUse.getAttribute("aria-disabled")).toBe("false");
  fireEvent.click(secondUse);

  await waitFor(() => expect(selectCalls).toHaveLength(3));
  expect(selectCalls[1]?.[2]).toEqual(["instructions_present"]);
  expect(selectCalls[2]?.[2]).toEqual(["instructions_present", "claude_config_present"]);
  await waitFor(() =>
    expect(
      within(row).getByText("Selection saved. The change takes effect when VIKI Agent restarts."),
    ).toBeTruthy(),
  );
});

test("an unavailable other vault shows the not-found chip", () => {
  const workspace = workspaceFixture({ name: "Old vault", root_available: false });
  const listing = listingFixture([workspace]);
  const capabilities = capabilitiesFixture({ workspace: { chat_only: false } });
  render(
    <OtherVaults
      api={fakeShellApi()}
      store={fakeStore()}
      snapshot={snapshotFixture(capabilities, listing)}
    />,
  );
  const row = screen.getByText("Old vault").closest(".other-vault-row") as HTMLElement;
  expect(within(row).getByText("Not found")).toBeTruthy();
});

test("a pending vault shows the pending chip and a cancel action, not Use this vault", async () => {
  const workspace = workspaceFixture({ name: "New vault", bootstrap: "pending" });
  const listing = listingFixture([workspace]);
  const capabilities = capabilitiesFixture({ workspace: { chat_only: false } });
  const api = fakeShellApi({ workspaces: listing });
  const store = fakeStore();
  render(<OtherVaults api={api} store={store} snapshot={snapshotFixture(capabilities, listing)} />);
  const row = screen.getByText("New vault").closest(".other-vault-row") as HTMLElement;
  expect(within(row).getByText("Creation is still in progress")).toBeTruthy();
  expect(within(row).queryByRole("button", { name: "Use this vault" })).toBeNull();
  fireEvent.click(within(row).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(api.calls.some((c) => c.method === "cancelBootstrap")).toBe(true));
  await waitFor(() =>
    expect(store.afterMutation).toHaveBeenCalledWith(["capabilities", "workspaces"]),
  );
});

test("a failed cancel shows the refusal instead of failing silently", async () => {
  const workspace = workspaceFixture({ name: "New vault", bootstrap: "pending" });
  const listing = listingFixture([workspace]);
  const capabilities = capabilitiesFixture({ workspace: { chat_only: false } });
  const api = fakeShellApi({ workspaces: listing });
  api.fail("cancelBootstrap", new ShellApiError(503, "unavailable"));
  render(
    <OtherVaults api={api} store={fakeStore()} snapshot={snapshotFixture(capabilities, listing)} />,
  );
  const row = screen.getByText("New vault").closest(".other-vault-row") as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe("The operation could not be completed."),
  );
  // The pending chip is still there: the row was never quietly cleared.
  expect(within(row).getByText("Creation is still in progress")).toBeTruthy();
});

test.each([
  [new ShellApiError(0, "timeout"), "No answer in time."],
  [new ShellApiError(404, "unknown_workspace"), null],
])("a cancel answered with %s reads the vaults again", async (failure, words) => {
  const workspace = workspaceFixture({ name: "New vault", bootstrap: "pending" });
  const listing = listingFixture([workspace]);
  const capabilities = capabilitiesFixture({ workspace: { chat_only: false } });
  const api = fakeShellApi({ workspaces: listing });
  const store = fakeStore();
  api.fail("cancelBootstrap", failure);
  render(<OtherVaults api={api} store={store} snapshot={snapshotFixture(capabilities, listing)} />);
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await waitFor(() =>
    expect(store.afterMutation).toHaveBeenCalledWith(["capabilities", "workspaces"]),
  );
  expect(screen.queryByRole("alert")?.textContent ?? null).toBe(words);
});

test("a failed select shows the refusal instead of failing silently", async () => {
  const workspace = workspaceFixture({ name: "My notes" });
  const listing = listingFixture([workspace]);
  const capabilities = capabilitiesFixture({ workspace: { chat_only: true } });
  const api = fakeShellApi({ workspaces: listing });
  api.fail("selectWorkspace", new ShellApiError(503, "unavailable"));
  render(
    <OtherVaults api={api} store={fakeStore()} snapshot={snapshotFixture(capabilities, listing)} />,
  );
  const row = screen.getByText("My notes").closest(".other-vault-row") as HTMLElement;
  fireEvent.click(within(row).getByRole("button", { name: "Use this vault" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe("The operation could not be completed."),
  );
});

test("the Chat only row's Use this vault posts a null workspace id", async () => {
  // `workspace.select` is enabled only while a vault row exists, so the listing holds one: the
  // active vault, which `otherVaults` leaves out, isolating the Chat only row. A project row
  // beside it must not show up as a vault.
  const VAULT = "11111111-1111-4111-8111-111111111111";
  const listing = listingFixture([
    workspaceFixture({ workspace_id: VAULT, name: "Active vault" }),
    workspaceFixture({
      workspace_id: "44444444-4444-4444-8444-444444444444",
      kind: "code",
      name: "Project",
    }),
  ]);
  const capabilities = capabilitiesFixture({
    workspace: {
      chat_only: false,
      active: {
        id: VAULT,
        kind: "vault",
        name: "Active vault",
        policy: "ordinary",
        layout: "unknown",
        source: "created",
        aliased: false,
        root_available: true,
      },
    },
  });
  const api = fakeShellApi({ workspaces: listing });
  render(
    <OtherVaults api={api} store={fakeStore()} snapshot={snapshotFixture(capabilities, listing)} />,
  );
  expect(screen.getByText("Chat only (no folder)")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Use this vault" }));
  await waitFor(() =>
    expect(api.calls.some((c) => c.method === "selectWorkspace" && c.args[1] === null)).toBe(true),
  );
  // The fake's own active is still its default scratch, so posting null is a no-op selection —
  // the same "already in use" branch the scratch row hits on the Vault page.
  await waitFor(() => expect(screen.getByText("This vault is already in use.")).toBeTruthy());
});

test("the Chat only row is omitted once the active workspace is already scratch", () => {
  const listing = listingFixture([workspaceFixture()]);
  const capabilities = capabilitiesFixture({ workspace: { chat_only: true } });
  render(
    <OtherVaults
      api={fakeShellApi()}
      store={fakeStore()}
      snapshot={snapshotFixture(capabilities, listing)}
    />,
  );
  expect(screen.getByText("My notes")).toBeTruthy();
  expect(screen.queryByText("Chat only (no folder)")).toBeNull();
});

test("renders nothing when there are no other vaults and the active workspace is already scratch", () => {
  const listing = listingFixture([]);
  const capabilities = capabilitiesFixture({ workspace: { chat_only: true } });
  const { container } = render(
    <OtherVaults
      api={fakeShellApi()}
      store={fakeStore()}
      snapshot={snapshotFixture(capabilities, listing)}
    />,
  );
  expect(container.firstChild).toBeNull();
});

test("Use this vault is disabled with a reason in a recovery window", () => {
  const listing = listingFixture([]);
  const capabilities = capabilitiesFixture({ workspace: { active: null, chat_only: false } });
  const api = fakeShellApi();
  render(
    <OtherVaults
      api={api}
      store={fakeStore()}
      snapshot={snapshotFixture(capabilities, listing, { recovery: true })}
    />,
  );
  const button = screen.getByRole("button", { name: "Use this vault" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.getAttribute("title")).toBe("Unavailable in recovery mode.");
  const describedBy = button.getAttribute("aria-describedby");
  expect(describedBy).not.toBeNull();
  expect(document.getElementById(describedBy as string)?.textContent).toBe(
    "Unavailable in recovery mode.",
  );
  fireEvent.click(button);
  expect(api.calls.some((c) => c.method === "selectWorkspace")).toBe(false);
});

test("the line has one space after the label and a middot between items, not doubled before the restart note", () => {
  // No active workspace at all: every vault-kind row counts as "other", and chat-only also
  // shows (its active kind is not "scratch") — one case exercises both separators at once.
  const workspace = workspaceFixture({ name: "My notes" });
  const listing = listingFixture([workspace]);
  const capabilities = capabilitiesFixture({ workspace: { active: null, chat_only: false } });
  render(
    <OtherVaults
      api={fakeShellApi()}
      store={fakeStore()}
      snapshot={snapshotFixture(capabilities, listing)}
    />,
  );
  const line = screen.getByText("Other vaults:").closest(".settings-note");
  expect(line?.textContent).toBe(
    "Other vaults: My notesUse this vault · Chat only (no folder)Use this vault",
  );
});
