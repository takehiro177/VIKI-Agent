import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { ShellApiError, type WorkspaceJson } from "../../clients/app/shellApi";
import type { CodeApi } from "../../clients/code/codeApi";
import { RootsApiError } from "../../clients/code/rootsApi";
import { resetRoots } from "../../state/sessionRoots";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import {
  type FolderGroup,
  folderGrouping,
  GROUPS_KEY,
  type WorkbenchGroups,
} from "./groupSettings";
import { Workbench, type WorkbenchRoots } from "./Workbench";

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";
const C = "00000000-0000-4000-8000-00000000000c";
const GONE = "00000000-0000-4000-8000-00000000000d";
const G = "00000000-0000-4000-8000-0000000000f1";

afterEach(() => {
  cleanup();
  resetRoots();
});

const folder = (id: string, name: string, over: Partial<WorkspaceJson> = {}) =>
  ({
    workspace_id: id,
    kind: "code",
    name,
    root: `C:/projects/${name}`,
    root_available: true,
    root_physical_id: `p-${name}`,
    policy: "ordinary",
    policy_revision: 3,
    persistent: true,
    ...over,
  }) as WorkspaceJson;
const FOLDERS = [folder(A, "Alpha"), folder(B, "Beta"), folder(C, "Gamma")];

function rootsStub(over: Partial<WorkbenchRoots> = {}): WorkbenchRoots {
  return {
    api: {
      roots: vi.fn().mockResolvedValue({ roots: [], truncated: false }),
      worktrees: vi.fn().mockResolvedValue({ worktrees: [], truncated: false }),
      record: vi.fn(),
      create: vi.fn(),
      remove: vi.fn(),
      archives: vi.fn(async () => {
        throw new RootsApiError("unavailable");
      }),
      cleanup: vi.fn(async () => {
        throw new RootsApiError("unavailable");
      }),
      restore: vi.fn(async () => {
        throw new RootsApiError("unavailable");
      }),
    },
    onStartSession: vi.fn().mockResolvedValue(null),
    onStartTask: vi.fn().mockResolvedValue(null),
    ...over,
  };
}

/** The Workbench with groups kept in state, as App keeps them in the settings document. */
function setup(
  initial: FolderGroup[] = [],
  { roots = rootsStub(), fail }: { roots?: WorkbenchRoots; fail?: unknown } = {},
) {
  const saved: { groups: readonly FolderGroup[] } = { groups: initial };
  const change = vi.fn();
  function Harness() {
    const [groups, setGroups] = useState<readonly FolderGroup[]>(initial);
    const value: WorkbenchGroups = {
      groups,
      disabled: false,
      async change(update) {
        change(update);
        if (fail) throw fail;
        saved.groups = update(saved.groups);
        setGroups(saved.groups);
      },
    };
    return (
      <Workbench
        api={
          {
            tree: vi.fn().mockResolvedValue({ path: "", entries: [], truncated: false }),
          } as unknown as CodeApi
        }
        folders={FOLDERS}
        activeId={A}
        onQuote={vi.fn()}
        onOpenInEditor={vi.fn()}
        onOpenSettings={vi.fn()}
        onBack={vi.fn()}
        fontSize={13}
        lineWrap={false}
        roots={roots}
        groups={value}
      />
    );
  }
  render(<Harness />);
  return { saved, change, roots };
}

const settle = () => act(async () => {});
const groupBox = () => screen.getByRole("group", { name: "Saved folder groups" });
const checkbox = (name: string) => screen.getByRole<HTMLInputElement>("checkbox", { name });

test("the selection is saved as a named group, the primary folder first", async () => {
  const { saved } = setup();
  expect(within(groupBox()).getByText("No saved groups yet.")).toBeTruthy();
  const save = within(groupBox()).getByRole<HTMLButtonElement>("button", {
    name: "Save selection as group",
  });
  expect(save.disabled).toBe(true);
  expect(within(groupBox()).getByText("Select at least 2 folders to save a group.")).toBeTruthy();
  fireEvent.click(checkbox("Gamma C:/projects/Gamma"));
  fireEvent.change(within(groupBox()).getByLabelText("Group name"), {
    target: { value: "  Front and back  " },
  });
  fireEvent.click(save);
  await settle();
  expect(saved.groups).toEqual([
    { id: expect.stringMatching(/^[0-9a-f-]{36}$/), name: "Front and back", workspace_ids: [A, C] },
  ]);
  expect(within(groupBox()).getByText("Front and back")).toBeTruthy();
  expect((within(groupBox()).getByLabelText("Group name") as HTMLInputElement).value).toBe("");
});

test("a name that is empty or too long is refused before any write", async () => {
  const { change } = setup();
  fireEvent.click(checkbox("Beta C:/projects/Beta"));
  const name = within(groupBox()).getByLabelText("Group name");
  const save = within(groupBox()).getByRole("button", { name: "Save selection as group" });
  for (const value of ["   ", "x".repeat(41)]) {
    fireEvent.change(name, { target: { value } });
    fireEvent.click(save);
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("Outside the allowed length.");
  }
  expect(change).not.toHaveBeenCalled();
});

test("a server refusal of the setting shows its field words", async () => {
  const fail = new ShellApiError(400, "invalid_settings", {
    fields: { [GROUPS_KEY]: "control_characters" },
  });
  setup([], { fail });
  fireEvent.click(checkbox("Beta C:/projects/Beta"));
  fireEvent.change(within(groupBox()).getByLabelText("Group name"), { target: { value: "Pair" } });
  fireEvent.click(within(groupBox()).getByRole("button", { name: "Save selection as group" }));
  await settle();
  expect(screen.getByRole("alert").textContent).toBe("Control characters are not allowed.");
});

test("using a group fills the selection with its first folder as the primary one", async () => {
  const { roots } = setup([{ id: G, name: "Trio", workspace_ids: [B, A, C] }]);
  fireEvent.click(screen.getByRole("button", { name: "Use group Trio" }));
  expect((screen.getByLabelText("Code folder") as HTMLSelectElement).value).toBe(B);
  expect(checkbox("Alpha C:/projects/Alpha").checked).toBe(true);
  expect(checkbox("Gamma C:/projects/Gamma").checked).toBe(true);
  expect(screen.getByText("Selected the folders of Trio.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "New session with selected folders" }));
  await settle();
  expect(roots.onStartSession).toHaveBeenCalledExactlyOnceWith({
    workspace_id: B,
    worktree_id: null,
    additional_workspace_ids: [A, C],
  });
});

test("a group is renamed and deleted in place", async () => {
  const { saved } = setup([
    { id: G, name: "Trio", workspace_ids: [B, A, C] },
    { id: A, name: "Other", workspace_ids: [A, B] },
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Rename group Trio" }));
  fireEvent.change(screen.getByLabelText("New name for Trio"), { target: { value: "Renamed" } });
  fireEvent.click(screen.getByRole("button", { name: "Save name" }));
  await settle();
  expect(saved.groups.map((group) => group.name)).toEqual(["Renamed", "Other"]);
  expect(saved.groups[0]?.workspace_ids).toEqual([B, A, C]);
  fireEvent.click(screen.getByRole("button", { name: "Delete group Renamed" }));
  await settle();
  expect(saved.groups).toEqual([{ id: A, name: "Other", workspace_ids: [A, B] }]);
  expect(screen.queryByText("Renamed")).toBeNull();
});

test("a group's folder that is no longer registered shows as missing, and a task asks first", async () => {
  const { roots } = setup([{ id: G, name: "With gone", workspace_ids: [GONE, A, B] }]);
  const row = within(groupBox()).getByText("With gone").closest("li") as HTMLElement;
  expect(within(row).getByText("Missing folder")).toBeTruthy();
  expect(within(row).getByText("This folder is no longer registered.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Use group With gone" }));
  expect((screen.getByLabelText("Code folder") as HTMLSelectElement).value).toBe(A);
  fireEvent.click(screen.getByRole("button", { name: "New task across folders" }));
  const ask = screen.getByRole("alertdialog", { name: "Start without some folders?" });
  expect(within(ask).getByText("Missing folder")).toBeTruthy();
  expect(roots.onStartTask).not.toHaveBeenCalled();
  fireEvent.click(within(ask).getByRole("button", { name: "Start without them" }));
  await settle();
  expect(roots.onStartTask).toHaveBeenCalledExactlyOnceWith({
    branch: expect.any(String),
    folders: [FOLDERS[0], FOLDERS[1]],
  });
});

test("cancelling the question starts nothing", async () => {
  const { roots } = setup([{ id: G, name: "With gone", workspace_ids: [A, GONE, B] }]);
  fireEvent.click(screen.getByRole("button", { name: "Use group With gone" }));
  fireEvent.click(screen.getByRole("button", { name: "New task across folders" }));
  fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(roots.onStartTask).not.toHaveBeenCalled();
});

test("folderGrouping reads the saved list and writes compact JSON from the newest one", async () => {
  const older = [{ id: G, name: "Old", workspace_ids: [A, B] }];
  const newest = [...older, { id: C, name: "New\u00e9", workspace_ids: [B, C] }];
  const patch = vi.fn().mockResolvedValue({});
  const snapshot = (groups: unknown) =>
    ({
      settings: { read_only: false, effective: { [GROUPS_KEY]: JSON.stringify(groups) } },
    }) as unknown as ShellSnapshot;
  const store = {
    getSnapshot: () => snapshot(newest),
    patch,
  } as unknown as ShellStore;
  const grouping = folderGrouping(store, snapshot(older));
  expect(grouping.groups).toEqual(older);
  expect(grouping.disabled).toBe(false);
  await grouping.change((current) => current.filter((group) => group.id !== G));
  const sent = patch.mock.calls[0]?.[0] as Record<string, string>;
  expect(Object.keys(sent)).toEqual([GROUPS_KEY]);
  expect(sent[GROUPS_KEY]).toBe(
    JSON.stringify([{ id: C, name: "New\u00e9", workspace_ids: [B, C] }]),
  );
  expect(sent[GROUPS_KEY]).not.toMatch(/\n/);
  expect(folderGrouping(store, { settings: null } as unknown as ShellSnapshot)).toMatchObject({
    groups: [],
    disabled: true,
  });
  expect(folderGrouping(store, snapshot("not json")).groups).toEqual([]);
});
