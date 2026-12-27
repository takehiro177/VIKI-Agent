/** ProjectSettings: a project's Trust, Share with vault chats switch, Claude account, Open in VS
 * Code and Remove from list. It carries the cases the Settings workspace list, row menu and page
 * tests held for a code row: a tick is the Share switch, the row menu's items are buttons. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type {
  Capabilities,
  RemoveResult,
  SettingsPatchResult,
  SettingsView,
  WorkspaceJson,
  WorkspacesListing,
} from "../../clients/app/shellApi";
import { ShellApiError } from "../../clients/app/shellApi";
import { t } from "../../i18n/t";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import {
  capabilitiesFixture,
  type FakeShellApi,
  fakeShellApi,
  inspectionFixture,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import { PICKS_KEY } from "../Settings/claudeAccounts";
import { ProjectSettings, type ProjectSettingsProps } from "./ProjectSettings";

afterEach(cleanup);

const SHARE_KEY = "chat.workspace_ids";
const AUTO_KEY = "bots.auto_projects";
const WORK = "11111111-1111-4111-8111-111111111111";
const GONE = "99999999-9999-4999-8999-999999999999";

/** Protected only because it matched a protected folder when it was added. */
const MATCHED: Partial<WorkspaceJson> = {
  policy: "protected",
  identity: { established: false, git_root_oids: 0, inherits_from: GONE, probed_at: "" },
};

function codeRow(over: Partial<WorkspaceJson> = {}): WorkspaceJson {
  return workspaceFixture({
    workspace_id: "row-a",
    name: "Row A",
    kind: "code",
    policy: "ordinary",
    root: "C:/code/row-a",
    ...over,
  });
}

function sharedSettings(ids: readonly string[] | string): SettingsView {
  const base = settingsFixture();
  const value = typeof ids === "string" ? ids : JSON.stringify(ids);
  return { ...base, effective: { ...base.effective, [SHARE_KEY]: value } };
}

function withPicks(picks: Record<string, string>, shared: readonly string[] = []): SettingsView {
  const base = sharedSettings(shared);
  return { ...base, effective: { ...base.effective, [PICKS_KEY]: JSON.stringify(picks) } };
}

const WITH_ACCOUNTS = capabilitiesFixture({
  provider: {
    accounts: [
      { id: "default", label: null, folder_exists: true },
      { id: WORK, label: "Work", folder_exists: true },
    ],
  },
});

function snapshotOf(
  listing: WorkspacesListing,
  settings: SettingsView | null,
  capabilities: Capabilities = capabilitiesFixture(),
): ShellSnapshot {
  return {
    capabilities,
    capabilitiesStatus: "ready",
    settings,
    settingsStatus: settings === null ? "unavailable" : "ready",
    workspaces: listing,
    workspacesStatus: "ready",
    errors: { capabilities: "", settings: "", workspaces: "" },
    recovery: false,
    checkRunning: null,
  };
}

interface Setup {
  folder?: Partial<WorkspaceJson>;
  others?: WorkspaceJson[];
  settings?: SettingsView | null;
  capabilities?: Capabilities;
  api?: FakeShellApi;
  /** The listing the store answers with after a refresh. */
  refreshed?: WorkspacesListing;
  props?: Partial<ProjectSettingsProps>;
}

function setup(opts: Setup = {}) {
  const folder = codeRow(opts.folder);
  const listing = listingFixture([folder, ...(opts.others ?? [])]);
  const settings = opts.settings === undefined ? sharedSettings([]) : opts.settings;
  const snapshot = snapshotOf(listing, settings, opts.capabilities);
  const api = opts.api ?? fakeShellApi();
  let current = settings;
  const live = (): ShellSnapshot => ({
    ...snapshot,
    settings: current,
    workspaces: opts.refreshed ?? listing,
  });
  const store = {
    getSnapshot: live,
    subscribe: () => () => {},
    patch: vi.fn(async (changes: Record<string, unknown>) => {
      if (current !== null)
        current = { ...current, effective: { ...current.effective, ...changes } };
      return { ...settingsFixture(), command_id: "cmd", replayed: false } as SettingsPatchResult;
    }),
    afterMutation: vi.fn(async () => {}),
    adoptSettings: vi.fn((view: SettingsView) => {
      current = view;
    }),
    refreshWorkspaces: vi.fn(async () => {}),
  } as unknown as ShellStore & {
    patch: ReturnType<typeof vi.fn>;
    afterMutation: ReturnType<typeof vi.fn>;
    refreshWorkspaces: ReturnType<typeof vi.fn>;
  };
  const props: ProjectSettingsProps = {
    folder,
    api,
    store,
    snapshot,
    ...opts.props,
  };
  const view = render(<ProjectSettings {...props} />);
  return { folder, store, api, props, view };
}

const share = () => screen.getByRole("switch", { name: "Share with vault chats" });

describe("ProjectSettings trust", () => {
  test("a trusted project says so and shows the trust panel", async () => {
    const api = fakeShellApi({
      inspection: inspectionFixture({ workspace_id: "row-a", policy: "ordinary" }),
    });
    setup({ api });
    expect(screen.getByRole("heading", { name: "Trust" })).toBeTruthy();
    expect(screen.getByText("Trusted")).toBeTruthy();
    expect(screen.getByText("This project is trusted: chats can work in it.")).toBeTruthy();
    await waitFor(() => expect(api.calls.some((call) => call.method === "policy")).toBe(true));
    expect(await screen.findByRole("button", { name: "Stop trusting" })).toBeTruthy();
  });

  test.each([
    ["protected" as const, "Protected"],
    ["existing_readonly" as const, "Not trusted"],
    ["ordinary" as const, "Trusted"],
  ])("the %s chip reads %s", (policy, text) => {
    setup({ folder: { policy } });
    expect(screen.getByText(text, { selector: ".chip" })).toBeTruthy();
  });

  test("an untrusted project says to trust it", () => {
    setup({ folder: { policy: "existing_readonly" } });
    // The line is visible; the share switch repeats it as its hidden reason.
    expect(screen.getAllByText("Trust this project to work in it.").length).toBeGreaterThan(0);
    expect(screen.getByText("Trust this project to work in it.", { selector: "p" })).toBeTruthy();
  });

  test("a missing folder reads Folder not found, offers no trust panel and says why", () => {
    const { api } = setup({ folder: { root_available: false } });
    expect(screen.getByText("Folder not found", { selector: ".chip" })).toBeTruthy();
    expect(
      screen.getByText("The folder is gone. Remove it from the list.", { selector: "p" }),
    ).toBeTruthy();
    expect(api.calls.some((call) => call.method === "policy")).toBe(false);
  });

  test("focusTrust moves focus to Trust this folder, then calls onFocusDone once", async () => {
    const onFocusDone = vi.fn();
    setup({
      folder: { policy: "existing_readonly" },
      props: { focusTrust: true, onFocusDone },
    });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "Trust this folder" }),
      ),
    );
    expect(onFocusDone).toHaveBeenCalledTimes(1);
  });

  test("focusTrust on a trusted project has nothing to focus and just reports done", () => {
    const onFocusDone = vi.fn();
    setup({ props: { focusTrust: true, onFocusDone } });
    expect(onFocusDone).toHaveBeenCalledTimes(1);
  });

  test("a project protected by a match says why, offers Remove and takes the focus there", async () => {
    const onFocusDone = vi.fn();
    const { api } = setup({
      api: fakeShellApi({
        inspection: inspectionFixture({ workspace_id: "row-a", policy: "protected" }),
      }),
      folder: MATCHED,
      props: { focusTrust: true, onFocusDone },
    });
    expect(screen.getByText(t("projects.why.protected_match"), { selector: "p" })).toBeTruthy();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove from list" }));
    expect(onFocusDone).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(api.calls.some((call) => call.method === "policy")).toBe(true));
    expect(screen.queryByRole("button", { name: "Trust this folder" })).toBeNull();
  });

  test("focusTrust on a missing folder lands on Remove from list, then reports done", async () => {
    const onFocusDone = vi.fn();
    setup({
      folder: { root_available: false },
      props: { focusTrust: true, onFocusDone },
    });
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Remove from list" }));
    expect(onFocusDone).toHaveBeenCalledTimes(1);
  });

  test("stopping trust prunes a shared id that is no longer trusted", async () => {
    const api = fakeShellApi({
      inspection: inspectionFixture({
        workspace_id: "row-a",
        policy: "ordinary",
        acknowledgements_required: [],
      }),
    });
    const { store, folder } = setup({
      api,
      settings: sharedSettings(["row-a"]),
      refreshed: listingFixture([{ ...codeRow(), policy: "existing_readonly" }]),
    });
    expect(folder.workspace_id).toBe("row-a");
    fireEvent.click(await screen.findByRole("button", { name: "Stop trusting" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() => expect(store.refreshWorkspaces).toHaveBeenCalled());
    await waitFor(() =>
      expect(store.patch).toHaveBeenCalledWith({ [SHARE_KEY]: JSON.stringify([]) }),
    );
  });
});

describe("ProjectSettings Share with vault chats", () => {
  test("the switch shows whether this project is shared", () => {
    setup({ settings: sharedSettings(["row-a"]) });
    expect(share().getAttribute("aria-checked")).toBe("true");
    cleanup();
    setup();
    expect(share().getAttribute("aria-checked")).toBe("false");
  });

  test("turning it on writes the sorted ids, keeping the other shared projects", () => {
    const { store } = setup({
      others: [codeRow({ workspace_id: "row-0", name: "Row 0" })],
      settings: sharedSettings(["row-0"]),
    });
    fireEvent.click(share());
    expect(store.patch).toHaveBeenCalledWith({ [SHARE_KEY]: JSON.stringify(["row-0", "row-a"]) });
  });

  test("turning it off drops only this project", () => {
    const { store } = setup({
      others: [codeRow({ workspace_id: "row-b", name: "Row B" })],
      settings: sharedSettings(["row-a", "row-b"]),
    });
    fireEvent.click(share());
    expect(store.patch).toHaveBeenCalledWith({ [SHARE_KEY]: JSON.stringify(["row-b"]) });
  });

  test("a write drops a stored id that no longer matches a project", () => {
    const { store } = setup({ settings: sharedSettings(["row-gone"]) });
    fireEvent.click(share());
    expect(store.patch).toHaveBeenCalledWith({ [SHARE_KEY]: JSON.stringify(["row-a"]) });
  });

  test("an untrusted project's switch is off with the reason, and a click writes nothing", () => {
    const { store } = setup({ folder: { policy: "existing_readonly" } });
    expect(share().getAttribute("aria-disabled")).toBe("true");
    expect(share().getAttribute("title")).toBe("Trust this project to work in it.");
    fireEvent.click(share());
    expect(store.patch).not.toHaveBeenCalled();
  });

  test("a missing project's switch is off with the not-found reason", () => {
    setup({ folder: { root_available: false } });
    expect(share().getAttribute("aria-disabled")).toBe("true");
    expect(share().getAttribute("title")).toBe("The folder is gone. Remove it from the list.");
  });

  test("a project that is not saved for later is not shareable either", () => {
    setup({ folder: { persistent: false } });
    expect(share().getAttribute("aria-disabled")).toBe("true");
  });

  test("at the cap this project's switch is off with the cap reason, a shared one stays on", () => {
    const others = ["row-0", "row-1", "row-2"].map((id) => codeRow({ workspace_id: id, name: id }));
    setup({ others, settings: sharedSettings(["row-0", "row-1", "row-2"]) });
    expect(share().getAttribute("aria-disabled")).toBe("true");
    expect(share().getAttribute("title")).toBe(
      "Up to 3 projects. Turn another one off first. A shared project whose folder is missing keeps its place.",
    );
    cleanup();

    setup({ others, settings: sharedSettings(["row-a", "row-1", "row-2"]) });
    expect(share().getAttribute("aria-disabled")).toBe("false");
    expect((share() as HTMLInputElement).checked).toBe(true);
  });

  test.each([
    ["settings have not loaded yet", null] as const,
    ["the settings document is read-only", { ...settingsFixture(), read_only: true }] as const,
  ])("the switch is off when %s", (_label, settings) => {
    const { store } = setup({ settings });
    expect(share().getAttribute("aria-disabled")).toBe("true");
    expect(share().getAttribute("title")).toBe(
      "Settings are read-only; see the recovery guidance.",
    );
    fireEvent.click(share());
    expect(store.patch).not.toHaveBeenCalled();
  });

  test("a write in flight blocks a second click until it resolves", async () => {
    const { store } = setup();
    let resolvePatch: (() => void) | undefined;
    store.patch = vi.fn(
      () =>
        new Promise<SettingsPatchResult>((resolve) => {
          resolvePatch = () =>
            resolve({ ...settingsFixture(), command_id: "cmd", replayed: false });
        }),
    );
    fireEvent.click(share());
    await waitFor(() => expect(store.patch).toHaveBeenCalledTimes(1));
    expect(share().getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(share());
    expect(store.patch).toHaveBeenCalledTimes(1);
    await act(async () => resolvePatch?.());
    await waitFor(() => expect(share().getAttribute("aria-disabled")).toBe("false"));
  });

  test("an unreadable stored value reads as nothing shared", () => {
    setup({ settings: sharedSettings("{not json") });
    expect((share() as HTMLInputElement).checked).toBe(false);
  });

  test("a refused write shows why", async () => {
    const { store } = setup();
    store.patch = vi.fn(async () => {
      throw new ShellApiError(503, "busy");
    });
    fireEvent.click(share());
    await waitFor(() => expect(screen.getByRole("alert").textContent).toBeTruthy());
    expect(document.querySelector(".settings-error")).toBeTruthy();
  });

  test("the count line counts only shared projects chats can use", () => {
    setup({
      others: [codeRow({ workspace_id: "row-b", name: "Row B", policy: "existing_readonly" })],
      settings: sharedSettings(["row-a", "row-b"]),
    });
    expect(
      screen.getByText(
        "Shared with vault chats: 1 of 3. Applies to chats you start from now on; open chats keep theirs.",
      ),
    ).toBeTruthy();
  });

  test("a shared project whose folder is missing keeps its place: 3 of 3, the switch is off, nothing is written", () => {
    const others = [
      codeRow({ workspace_id: "row-m", name: "Row M", root_available: false }),
      codeRow({ workspace_id: "row-b", name: "Row B" }),
      codeRow({ workspace_id: "row-c", name: "Row C" }),
    ];
    const { store } = setup({ others, settings: sharedSettings(["row-m", "row-b", "row-c"]) });
    expect(screen.getByText(/^Shared with vault chats: 3 of 3\./)).toBeTruthy();
    expect(share().getAttribute("aria-disabled")).toBe("true");
    expect(share().getAttribute("title")).toContain("whose folder is missing keeps its place");
    fireEvent.click(share());
    expect(store.patch).not.toHaveBeenCalled();
  });

  test("the count line reads 0 of 3 when nothing is shared", () => {
    setup();
    expect(screen.getByText(/^Shared with vault chats: 0 of 3\./)).toBeTruthy();
  });
});

describe("ProjectSettings Remove from list", () => {
  function openRemove() {
    fireEvent.click(screen.getByRole("button", { name: "Remove from list" }));
  }

  test("a remove refused because a neighbour needs the protection names it", async () => {
    const api = fakeShellApi();
    api.fail(
      "removeWorkspace",
      new ShellApiError(409, "protected_nested", { extra: { name: "outer", path: "C:/outer" } }),
    );
    setup({ api, folder: MATCHED });
    openRemove();
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    expect(
      await screen.findByText(/^outer, at C:\/outer, holds this protected project/),
    ).toBeTruthy();
  });

  test("a project its user protected offers no Remove", () => {
    setup({ folder: { policy: "protected" } });
    expect(screen.getByText(t("projects.why.protected"), { selector: "p" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Remove from list" })).toBeNull();
  });

  test("a missing project offers Remove", () => {
    setup({ folder: { root_available: false } });
    expect(screen.getByRole("button", { name: "Remove from list" })).toBeTruthy();
  });

  test("the confirm card is named for the project, says nothing on disk changes, focus on Cancel", () => {
    setup();
    openRemove();
    const dialog = screen.getByRole("alertdialog", { name: "Remove Row A" });
    expect(dialog.textContent).toContain(
      "Remove Row A from VIKI Agent? Nothing on disk changes, and you can add the project again later. Its chats can't continue then, and its archived worktrees can't be restored here.",
    );
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("Remove prunes the share, refreshes, reports removed and closes the card", async () => {
    const onRemoved = vi.fn();
    const { api, store } = setup({
      folder: { policy: "existing_readonly", root_available: false },
      settings: sharedSettings(["row-a"]),
      props: { onRemoved },
    });
    openRemove();
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(api.calls.some((c) => c.method === "removeWorkspace")).toBe(true));
    expect(api.calls.find((c) => c.method === "removeWorkspace")?.args[1]).toBe("row-a");
    await waitFor(() =>
      expect(store.patch).toHaveBeenCalledWith({ [SHARE_KEY]: JSON.stringify([]) }),
    );
    expect(store.afterMutation).toHaveBeenCalledWith(["capabilities", "workspaces"]);
    await waitFor(() => expect(onRemoved).toHaveBeenCalledTimes(1));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("Remove keeps the share of a project this page does not list yet", async () => {
    const { store } = setup({ settings: sharedSettings(["row-a", "row-new"]) });
    openRemove();
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() =>
      expect(store.patch).toHaveBeenCalledWith({ [SHARE_KEY]: JSON.stringify(["row-new"]) }),
    );
  });

  test("removing an unshared project writes no share change", async () => {
    const { store, props } = setup({ props: { onRemoved: vi.fn() } });
    openRemove();
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() => expect(props.onRemoved).toHaveBeenCalled());
    expect(store.patch).not.toHaveBeenCalled();
  });

  test("Cancel closes the card without removing", () => {
    const { api } = setup();
    openRemove();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(api.calls.some((c) => c.method === "removeWorkspace")).toBe(false);
  });

  test("Escape cancels", () => {
    setup();
    openRemove();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("a remove refused by an unfinished save names where to resolve it", async () => {
    const api = fakeShellApi();
    api.fail("removeWorkspace", new ShellApiError(409, "unfinished_save"));
    setup({ api });
    openRemove();
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    expect(
      await screen.findByText(/Resolve it under Recovery in that vault's Vault view/),
    ).toBeTruthy();
  });

  test("a 404 on remove means already gone, not an error", async () => {
    const api = fakeShellApi();
    api.fail("removeWorkspace", new ShellApiError(404, "unknown_workspace"));
    const onRemoved = vi.fn();
    const { store } = setup({ api, props: { onRemoved } });
    openRemove();
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() =>
      expect(store.afterMutation).toHaveBeenCalledWith(["capabilities", "workspaces"]),
    );
    expect(onRemoved).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("another failure keeps the card open with the refusal and reports nothing removed", async () => {
    const api = fakeShellApi();
    api.fail("removeWorkspace", new ShellApiError(503, "busy"));
    const onRemoved = vi.fn();
    setup({ api, props: { onRemoved } });
    openRemove();
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(within(dialog).getByRole("alert")).toBeTruthy());
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    expect(onRemoved).not.toHaveBeenCalled();
  });

  test("a window without a connection says so instead of removing", async () => {
    setup({ props: { api: null } });
    openRemove();
    const dialog = screen.getByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(within(dialog).getByRole("alert")).toBeTruthy());
  });

  test("Remove is off while the removal runs", async () => {
    const api = fakeShellApi();
    let finish: (() => void) | undefined;
    api.removeWorkspace = vi.fn(
      () =>
        new Promise<RemoveResult>((resolve) => {
          finish = () => resolve({ workspace_id: "row-a", removed: true });
        }),
    );
    setup({ api });
    openRemove();
    const confirm = within(screen.getByRole("alertdialog")).getByRole("button", {
      name: "Remove",
    });
    fireEvent.click(confirm);
    await waitFor(() => expect(confirm.getAttribute("aria-disabled")).toBe("true"));
    fireEvent.click(confirm);
    expect(api.removeWorkspace).toHaveBeenCalledTimes(1);
    await act(async () => finish?.());
  });
});

test.each([true, false])(
  "project settings offer no editor handoff (available: %s)",
  (available) => {
    setup({ folder: { root_available: available } });
    expect(screen.queryByRole("button", { name: "Open in VS Code" })).toBeNull();
  },
);

describe("ProjectSettings Claude account", () => {
  test("no extra account this launch: no account select", () => {
    setup();
    expect(screen.queryByRole("heading", { name: "Claude account" })).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  test("the pick is written under this project's id, and Default removes it", async () => {
    const { store } = setup({
      capabilities: WITH_ACCOUNTS,
      settings: withPicks({ "bot:x": WORK }),
    });
    expect(screen.getByRole("heading", { name: "Claude account" })).toBeTruthy();
    const select = screen.getByRole("combobox", { name: "Claude account" }) as HTMLSelectElement;
    expect(select.value).toBe("default");
    expect([...select.options].map((option) => option.text)).toEqual([
      "Default (this computer's Claude Code home)",
      "Work",
    ]);
    await act(async () => {
      fireEvent.change(select, { target: { value: WORK } });
    });
    expect(store.patch).toHaveBeenLastCalledWith({
      [PICKS_KEY]: JSON.stringify({ "bot:x": WORK, "workspace:row-a": WORK }),
    });
    expect(screen.getByText("Saved").getAttribute("role")).toBe("status");

    await act(async () => {
      fireEvent.change(select, { target: { value: "default" } });
    });
    expect(store.patch).toHaveBeenLastCalledWith({
      [PICKS_KEY]: JSON.stringify({ "bot:x": WORK }),
    });
  });

  test("a pick naming an account that is gone stays selected, labelled as gone", () => {
    setup({
      capabilities: WITH_ACCOUNTS,
      settings: withPicks({ "workspace:row-a": GONE }),
    });
    const select = screen.getByRole("combobox", { name: "Claude account" }) as HTMLSelectElement;
    expect(select.value).toBe(GONE);
    expect(select.selectedOptions[0]?.text).toBe("An account that is no longer set up");
  });

  test("a gone pick keeps its select when no extra account runs, for this project only", () => {
    setup({ settings: withPicks({ "workspace:row-a": GONE }) });
    const select = screen.getByRole("combobox", { name: "Claude account" }) as HTMLSelectElement;
    expect(select.value).toBe(GONE);
    cleanup();
    setup({ settings: withPicks({ "workspace:row-b": GONE }) });
    expect(screen.queryByRole("combobox", { name: "Claude account" })).toBeNull();
  });

  test("a refused write says why", async () => {
    const { store } = setup({ capabilities: WITH_ACCOUNTS, settings: withPicks({}) });
    store.patch.mockRejectedValueOnce(new ShellApiError(409, "read_only"));
    await act(async () => {
      fireEvent.change(screen.getByRole("combobox", { name: "Claude account" }), {
        target: { value: WORK },
      });
    });
    expect(screen.getByRole("alert").textContent).toBe(
      "Settings are read-only; see the recovery guidance.",
    );
  });
});

describe("ProjectSettings look", () => {
  test("every button carries a styled variant", async () => {
    setup({
      capabilities: WITH_ACCOUNTS,
      folder: { policy: "existing_readonly" },
    });
    await screen.findByRole("button", { name: "Trust this folder" });
    const buttons = Array.from(document.querySelectorAll("button"));
    expect(screen.getByRole("button", { name: "Remove from list" })).toBeTruthy();
    expect(buttons).toHaveLength(2);
    for (const button of buttons) {
      const classes = button.className.split(/\s+/).filter(Boolean);
      const isBtnVariant =
        classes.includes("btn") &&
        (classes.includes("go") || classes.includes("alt") || classes.includes("txt"));
      expect(isBtnVariant || classes.includes("settings-pill")).toBe(true);
    }
  });

  test("the sections read Trust, Share with vault chats", () => {
    setup();
    const names = screen.getAllByRole("heading").map((h) => h.textContent);
    expect(names).toEqual(["Trust", "Share with vault chats", "Bots work on their own"]);
  });
});

describe("ProjectSettings Bots work on their own", () => {
  const auto = () => screen.getByRole("switch", { name: "Bots work on their own" });

  function autoSettings(ids: readonly string[]): SettingsView {
    const base = sharedSettings([]);
    return { ...base, effective: { ...base.effective, [AUTO_KEY]: JSON.stringify(ids) } };
  }

  test("it is off by default and says what it does", () => {
    setup();
    expect(auto().getAttribute("aria-checked")).toBe("false");
    expect(auto().getAttribute("aria-disabled")).toBe("false");
    const words = screen.getByText(/^Starts up to two cards/).textContent;
    expect(words).toContain("proof command is also required");
    expect(words).toContain("Claude Code's auto mode decides most commands");
    expect(words).not.toContain("Starts from the next card session");
  });

  test("turning it on writes the sorted ids, keeping the other projects", () => {
    const { store } = setup({
      others: [codeRow({ workspace_id: "row-0", name: "Row 0" })],
      settings: autoSettings(["row-0"]),
    });
    fireEvent.click(auto());
    expect(store.patch).toHaveBeenCalledWith({ [AUTO_KEY]: JSON.stringify(["row-0", "row-a"]) });
  });

  test("turning it off drops only this project", () => {
    const { store } = setup({ settings: autoSettings(["row-a", "row-z"]) });
    expect(auto().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(auto());
    expect(store.patch).toHaveBeenCalledWith({ [AUTO_KEY]: JSON.stringify(["row-z"]) });
  });

  test("an untrusted project's switch is off with the reason, and a click writes nothing", () => {
    const { store } = setup({ folder: { policy: "existing_readonly" } });
    expect(auto().getAttribute("aria-disabled")).toBe("true");
    expect(auto().getAttribute("title")).toBe("Trust this project to work in it.");
    fireEvent.click(auto());
    expect(store.patch).not.toHaveBeenCalled();
  });

  test("a missing project's switch is off with the not-found reason", () => {
    setup({ folder: { root_available: false } });
    expect(auto().getAttribute("aria-disabled")).toBe("true");
    expect(auto().getAttribute("title")).toBe("The folder is gone. Remove it from the list.");
  });

  test("a read-only settings document turns it off", () => {
    const { store } = setup({ settings: { ...settingsFixture(), read_only: true } });
    expect(auto().getAttribute("aria-disabled")).toBe("true");
    expect(auto().getAttribute("title")).toBe("Settings are read-only; see the recovery guidance.");
    fireEvent.click(auto());
    expect(store.patch).not.toHaveBeenCalled();
  });

  test("stopping trust prunes this project's id from the key", async () => {
    const api = fakeShellApi({
      inspection: inspectionFixture({
        workspace_id: "row-a",
        policy: "ordinary",
        acknowledgements_required: [],
      }),
    });
    const { store } = setup({
      api,
      settings: autoSettings(["row-a", "row-z"]),
      refreshed: listingFixture([{ ...codeRow(), policy: "existing_readonly" }]),
    });
    fireEvent.click(await screen.findByRole("button", { name: "Stop trusting" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    await waitFor(() =>
      expect(store.patch).toHaveBeenCalledWith({ [AUTO_KEY]: JSON.stringify(["row-z"]) }),
    );
  });

  test.each(["before", "during"])(
    "stopping trust keeps another project's change made %s its own write",
    async (when) => {
      const api = fakeShellApi({
        inspection: inspectionFixture({
          workspace_id: "row-a",
          policy: "ordinary",
          acknowledgements_required: [],
        }),
      });
      const { store } = setup({
        api,
        settings: autoSettings(["row-a", "row-z"]),
        refreshed: listingFixture([{ ...codeRow(), policy: "existing_readonly" }]),
      });
      // Meanwhile row-z is switched off and row-b on.
      const newer = autoSettings(["row-a", "row-b"]);
      if (when === "before")
        store.refreshWorkspaces.mockImplementation(async () => store.adoptSettings(newer));
      else
        store.patch.mockRejectedValueOnce(
          new ShellApiError(409, "stale_revision", { current: newer }),
        );
      fireEvent.click(await screen.findByRole("button", { name: "Stop trusting" }));
      fireEvent.click(screen.getByRole("button", { name: "Apply" }));
      await waitFor(() =>
        expect(store.patch).toHaveBeenLastCalledWith({ [AUTO_KEY]: JSON.stringify(["row-b"]) }),
      );
      expect(store.patch).toHaveBeenCalledTimes(when === "before" ? 1 : 2);
      expect(screen.queryByRole("alert")).toBeNull();
    },
  );

  test("Remove prunes this project's id from the key", async () => {
    const { store } = setup({
      folder: { root_available: false },
      settings: autoSettings(["row-a", "row-z"]),
      props: { onRemoved: vi.fn() },
    });
    fireEvent.click(screen.getByRole("button", { name: "Remove from list" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    await waitFor(() =>
      expect(store.patch).toHaveBeenCalledWith({ [AUTO_KEY]: JSON.stringify(["row-z"]) }),
    );
  });
});

test("removing a project drops its auto id and proof command in one write", async () => {
  const policy = { command: ["check"], timeout_s: 60, workflows: false };
  const settings = settingsFixture();
  const { store } = setup({
    folder: { root_available: false },
    settings: {
      ...settings,
      effective: {
        ...settings.effective,
        "bots.auto_projects": JSON.stringify(["row-a", "row-z"]),
        "bots.proof_commands": JSON.stringify({ "row-a": policy, "row-z": policy }),
      },
    },
    props: { onRemoved: vi.fn() },
  });
  fireEvent.click(screen.getByRole("button", { name: "Remove from list" }));
  fireEvent.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }));
  await waitFor(() =>
    expect(store.patch).toHaveBeenCalledWith({
      "bots.auto_projects": JSON.stringify(["row-z"]),
      "bots.proof_commands": JSON.stringify({ "row-z": policy }),
    }),
  );
  expect(store.patch).toHaveBeenCalledTimes(1);
});

test("saves the proof command as literal arguments only on the owner's click", () => {
  const settings = settingsFixture();
  const { store } = setup({
    settings: { ...settings, effective: { ...settings.effective, "bots.proof_commands": "{}" } },
  });
  fireEvent.change(screen.getByLabelText("Proof command"), {
    target: { value: "python\ncheck files.py" },
  });
  fireEvent.click(screen.getByLabelText(/Allow proven commits/));
  expect(store.patch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Save proof command" }));
  expect(store.patch).toHaveBeenCalledWith({
    "bots.proof_commands": JSON.stringify({
      "row-a": { command: ["python", "check files.py"], timeout_s: 600, workflows: true },
    }),
  });
});
