import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { WorktreeJson } from "../../clients/code/rootsApi";
import { t, tf } from "../../i18n/t";
import { noteWorktree, resetRoots } from "../../state/sessionRoots";
import type { TerminalRow } from "../../state/terminalProtocol";
import type { Terminals, TerminalsSnapshot } from "../../state/terminals";
import { terminalRefusal } from "../Workbench/TerminalLauncher";
import type { TerminalScreens } from "./TerminalScreens";
import { TerminalsView } from "./TerminalsView";

const A = "00000000-0000-4000-8000-0000000000a1";
const WT = "00000000-0000-4000-8000-0000000000c1";

afterEach(() => {
  cleanup();
  resetRoots();
  vi.restoreAllMocks();
});

const folder = (over: Partial<WorkspaceJson> = {}) =>
  ({
    workspace_id: A,
    kind: "code",
    name: "Alpha",
    policy: "ordinary",
    policy_revision: 3,
    root: "x",
    root_available: true,
    ...over,
  }) as WorkspaceJson;

const worktree = (over: Partial<WorktreeJson> = {}): WorktreeJson => ({
  worktree_id: WT,
  workspace_id: A,
  branch: "viki/wt1",
  base_oid: "1".repeat(40),
  path: "C:\\area\\wt1",
  state: "ready",
  created_at: "2026-10-03T10:00:00Z",
  updated_at: "2026-10-03T10:00:00Z",
  ...over,
});

let rowCounter = 0;
const row = (over: Partial<TerminalRow> = {}): TerminalRow => {
  rowCounter += 1;
  return {
    terminal_id: `term-${rowCounter}`,
    workspace_id: A,
    worktree_id: null,
    agent: "shell",
    label: "Shell",
    title: `Terminal ${rowCounter}`,
    activity: null,
    failed: false,
    exit_code: null,
    ended: false,
    created_at: "2026-11-28T00:00:00Z",
    cols: 80,
    rows: 24,
    ...over,
  };
};

function fakeTerminals(
  snapshotOver: Partial<TerminalsSnapshot> = {},
  apiOver: Partial<Terminals> = {},
): Terminals {
  const snapshot: TerminalsSnapshot = {
    ready: true,
    supported: true,
    windowsBuild: null,
    rows: [],
    ...snapshotOver,
  };
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    agents: vi.fn().mockResolvedValue([]),
    start: vi.fn().mockResolvedValue({ terminalId: "term-started" }),
    close: vi.fn().mockReturnValue(true),
    ...apiOver,
  };
}

function fakeScreens() {
  return { mount: vi.fn(), unmount: vi.fn(), fit: vi.fn(), focus: vi.fn() };
}

interface ShowOverrides {
  terminals?: Terminals;
  screens?: ReturnType<typeof fakeScreens>;
  folders?: readonly WorkspaceJson[];
  selectedId?: string | null;
  onSelect?: (id: string) => void;
  unread?: ReadonlySet<string>;
}

const settle = () => act(async () => {});

function show(over: ShowOverrides = {}) {
  const terminals = over.terminals ?? fakeTerminals();
  const screensFake = over.screens ?? fakeScreens();
  const folders = over.folders ?? [folder()];
  const onSelect = over.onSelect ?? vi.fn((_id: string) => {});
  const onBack = vi.fn();
  const onOpenUrl = vi.fn();
  const build = (selectedId: string | null) => (
    <TerminalsView
      terminals={terminals}
      screens={screensFake as unknown as TerminalScreens}
      folders={folders}
      selectedId={selectedId}
      onSelect={onSelect}
      unread={over.unread ?? new Set()}
      onBack={onBack}
      onOpenUrl={onOpenUrl}
    />
  );
  const result = render(build(over.selectedId ?? null));
  return {
    ...result,
    screensFake,
    onSelect,
    onBack,
    rerenderSelect: (id: string | null) => result.rerender(build(id)),
  };
}

describe("TerminalsView", () => {
  test("an unsupported platform hides the list and shows its words", () => {
    show({ terminals: fakeTerminals({ supported: false, rows: [row()] }) });
    expect(screen.getByRole("alert").textContent).toBe(t("terminals.unsupported"));
    expect(screen.queryByRole("tablist")).toBeNull();
    expect(screen.queryByRole("button", { name: t("terminals.new") })).toBeNull();
  });

  test.each<[string, Partial<TerminalRow>, "working" | "waiting" | "idle" | "ended", string]>([
    ["working", { activity: "working" }, "working", "Working"],
    ["waiting", { activity: "waiting" }, "waiting", "Needs input"],
    ["no report yet", { activity: null }, "idle", "Finished"],
    ["idle but not ended", { activity: "idle" }, "idle", "Finished"],
    ["ended, even though it was working", { activity: "working", ended: true }, "ended", "Ended"],
  ])("a %s row's dot reads data-activity=%s, labelled %s", (_desc, over, activity, label) => {
    show({ terminals: fakeTerminals({ rows: [row(over)] }) });
    const dot = document.querySelector(".term-dot");
    expect(dot?.getAttribute("data-activity")).toBe(activity);
    expect(dot?.getAttribute("aria-label")).toBe(label);
  });

  test("the caption joins the folder name and worktree branch, or falls back to Unknown folder", () => {
    act(() => noteWorktree(worktree()));
    const inWorktree = row({ worktree_id: WT });
    const unknownFolder = row({ workspace_id: "not-a-folder" });
    show({
      terminals: fakeTerminals({ rows: [inWorktree, unknownFolder] }),
      folders: [folder({ name: "Alpha" })],
    });
    expect(screen.getByText("Alpha · viki/wt1")).toBeTruthy();
    expect(screen.getByText("Unknown folder")).toBeTruthy();
  });

  test("the title is plain text, and the unread mark shows only for unread rows", () => {
    const seen = row({ title: "Seen one" });
    const unseen = row({ title: "Unread one" });
    show({
      terminals: fakeTerminals({ rows: [seen, unseen] }),
      unread: new Set([unseen.terminal_id]),
    });
    expect(screen.getByText("Seen one")).toBeTruthy();
    expect(screen.getByText("Unread one")).toBeTruthy();
    expect(screen.getAllByText(t("terminals.unread"))).toHaveLength(1);
  });

  test("clicking a tab selects it; clicking New then an existing tab returns to it", () => {
    const a = row();
    const { onSelect } = show({
      terminals: fakeTerminals({ rows: [a] }),
      selectedId: a.terminal_id,
    });
    fireEvent.click(screen.getByRole("button", { name: t("terminals.new") }));
    expect(screen.getByLabelText(t("terminals.folder"))).toBeTruthy();
    fireEvent.click(screen.getByText(a.title));
    expect(onSelect).toHaveBeenCalledWith(a.terminal_id);
    expect(screen.queryByLabelText(t("terminals.folder"))).toBeNull();
  });

  test("selecting a running terminal mounts, fits and focuses its screen; switching away unmounts it; an ended row never mounts one", () => {
    const a = row();
    const b = row();
    const ended = row({ ended: true, exit_code: 0 });
    const { screensFake, rerenderSelect } = show({
      terminals: fakeTerminals({ rows: [a, b, ended] }),
      selectedId: a.terminal_id,
    });
    expect(screensFake.mount).toHaveBeenCalledTimes(1);
    const [mountedId, host] = screensFake.mount.mock.calls[0] ?? [];
    expect(mountedId).toBe(a.terminal_id);
    expect(host).toBeInstanceOf(HTMLElement);
    expect(screensFake.fit).toHaveBeenCalledWith(a.terminal_id);
    expect(screensFake.focus).toHaveBeenCalledWith(a.terminal_id);

    rerenderSelect(b.terminal_id);
    expect(screensFake.unmount).toHaveBeenCalledWith(a.terminal_id);
    expect(screensFake.mount).toHaveBeenCalledWith(b.terminal_id, expect.anything());

    screensFake.mount.mockClear();
    rerenderSelect(ended.terminal_id);
    expect(screensFake.unmount).toHaveBeenCalledWith(b.terminal_id);
    expect(screensFake.mount).not.toHaveBeenCalled();
  });

  test("a running terminal selected as the view opens (a notice's click) ends with keyboard focus; otherwise the heading has it", () => {
    const a = row();
    const screensFake = fakeScreens();
    // What the real screens do: `focus` focuses the xterm input that `mount` put in the host.
    const input = document.createElement("textarea");
    screensFake.mount.mockImplementation((_id: string, host: HTMLElement) =>
      host.appendChild(input),
    );
    screensFake.focus.mockImplementation(() => input.focus());
    show({
      terminals: fakeTerminals({ rows: [a] }),
      screens: screensFake,
      selectedId: a.terminal_id,
    });
    expect(document.activeElement).toBe(input);
    cleanup();

    show({ terminals: fakeTerminals({ rows: [a] }) });
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: t("terminals.title") }),
    );
  });

  test("unmounting the view unmounts its screen", () => {
    const a = row();
    const { screensFake, unmount } = show({
      terminals: fakeTerminals({ rows: [a] }),
      selectedId: a.terminal_id,
    });
    unmount();
    expect(screensFake.unmount).toHaveBeenCalledWith(a.terminal_id);
  });

  test.each([
    ["the one that slides into its place", [0, 1, 2], 1, 2],
    ["the one before it, when it was last", [0, 1], 1, 0],
  ])("closing the selected tab selects %s", (_desc, indices, closeAt, expectAt) => {
    const rows = indices.map(() => row());
    const closeId = rows[closeAt]?.terminal_id as string;
    const expectId = rows[expectAt]?.terminal_id as string;
    const close = vi.fn().mockReturnValue(true);
    const { onSelect } = show({
      terminals: fakeTerminals({ rows }, { close }),
      selectedId: closeId,
    });
    fireEvent.click(
      screen.getByRole("button", {
        name: tf("terminals.close", { title: (rows[closeAt] as TerminalRow).title }),
      }),
    );
    expect(close).toHaveBeenCalledWith(closeId);
    expect(onSelect).toHaveBeenCalledWith(expectId);
  });

  test("closing a background tab closes it without moving the selection", () => {
    const a = row();
    const b = row();
    const close = vi.fn().mockReturnValue(true);
    const { onSelect } = show({
      terminals: fakeTerminals({ rows: [a, b] }, { close }),
      selectedId: a.terminal_id,
    });
    fireEvent.click(
      screen.getByRole("button", { name: tf("terminals.close", { title: b.title }) }),
    );
    expect(close).toHaveBeenCalledWith(b.terminal_id);
    expect(onSelect).not.toHaveBeenCalled();
  });

  test.each([
    [1, tf("terminals.ended", { title: "Build", code: 1 })],
    [null, tf("terminals.ended_unknown", { title: "Build" })],
  ])("an ended row with exit code %s shows its banner text", (exitCode, expected) => {
    const ended = row({ ended: true, exit_code: exitCode, title: "Build" });
    show({ terminals: fakeTerminals({ rows: [ended] }), selectedId: ended.terminal_id });
    expect(screen.getByText(expected)).toBeTruthy();
    expect(document.querySelector(".terminals-screen-host")).toBeNull();
  });

  test("Start again re-sends the same folder, worktree and agent, and selects the new terminal", async () => {
    const ended = row({
      ended: true,
      exit_code: 1,
      workspace_id: A,
      worktree_id: WT,
      agent: "codex",
    });
    const start = vi.fn().mockResolvedValue({ terminalId: "term-new" });
    const { onSelect } = show({
      terminals: fakeTerminals({ rows: [ended] }, { start }),
      selectedId: ended.terminal_id,
    });
    fireEvent.click(screen.getByRole("button", { name: t("terminals.again") }));
    expect(start).toHaveBeenCalledWith({
      workspaceId: A,
      worktreeId: WT,
      agent: "codex",
      cols: 120,
      rows: 30,
    });
    await settle();
    expect(onSelect).toHaveBeenCalledWith("term-new");
  });

  test("Start again shows a terminals.refusal row's words, or the Workbench launcher's fallback", async () => {
    const ended = row({ ended: true, exit_code: 1 });
    const start = vi.fn().mockResolvedValue({ code: "terminal_limit" });
    show({ terminals: fakeTerminals({ rows: [ended] }, { start }), selectedId: ended.terminal_id });
    fireEvent.click(screen.getByRole("button", { name: t("terminals.again") }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe(
      "16 terminals are open. Close one to start another.",
    );

    start.mockResolvedValue({ code: "trust_required" });
    fireEvent.click(screen.getByRole("button", { name: t("terminals.again") }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe(terminalRefusal("trust_required"));
  });

  test("Close in the ended banner closes it and selects the neighbour", () => {
    const ended = row({ ended: true, exit_code: 1 });
    const other = row();
    const close = vi.fn().mockReturnValue(true);
    const { onSelect } = show({
      terminals: fakeTerminals({ rows: [ended, other] }, { close }),
      selectedId: ended.terminal_id,
    });
    const banner = within(document.querySelector(".terminals-ended") as HTMLElement);
    fireEvent.click(
      banner.getByRole("button", { name: tf("terminals.close", { title: ended.title }) }),
    );
    expect(close).toHaveBeenCalledWith(ended.terminal_id);
    expect(onSelect).toHaveBeenCalledWith(other.terminal_id);
  });

  test("the New terminal button, or no rows at all, shows the launch form; starting one selects it", async () => {
    const existing = row();
    show({ terminals: fakeTerminals({ rows: [] }) });
    expect(screen.getByLabelText(t("terminals.folder"))).toBeTruthy();
    cleanup();

    const start = vi.fn().mockResolvedValue({ terminalId: "term-new" });
    const { onSelect } = show({ terminals: fakeTerminals({ rows: [existing] }, { start }) });
    expect(screen.queryByLabelText(t("terminals.folder"))).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("terminals.new") }));
    expect(screen.getByLabelText(t("terminals.folder"))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t("terminals.start") }));
    await settle();
    expect(onSelect).toHaveBeenCalledWith("term-new");
  });

  test("selecting a different terminal from outside drops out of the New pane", () => {
    const a = row();
    const b = row();
    const { rerenderSelect } = show({
      terminals: fakeTerminals({ rows: [a, b] }),
      selectedId: a.terminal_id,
    });
    fireEvent.click(screen.getByRole("button", { name: t("terminals.new") }));
    expect(screen.getByLabelText(t("terminals.folder"))).toBeTruthy();
    rerenderSelect(b.terminal_id);
    expect(screen.queryByLabelText(t("terminals.folder"))).toBeNull();
  });
});
