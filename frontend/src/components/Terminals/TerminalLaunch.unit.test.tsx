import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { WorktreeJson } from "../../clients/code/rootsApi";
import { noteWorktree, resetRoots } from "../../state/sessionRoots";
import type { AgentRow } from "../../state/terminalProtocol";
import type { Terminals } from "../../state/terminals";
import { terminalRefusal } from "../Workbench/TerminalLauncher";
import { TerminalLaunch } from "./TerminalLaunch";

const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b1";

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

let wtCounter = 0;
const worktree = (over: Partial<WorktreeJson> = {}): WorktreeJson => {
  wtCounter += 1;
  return {
    worktree_id: `00000000-0000-4000-8000-${String(wtCounter).padStart(12, "0")}`,
    workspace_id: A,
    branch: `viki/b${wtCounter}`,
    base_oid: "1".repeat(40),
    path: `C:\\area\\wt${wtCounter}`,
    state: "ready",
    created_at: "2026-10-03T10:00:00Z",
    updated_at: "2026-10-03T10:00:00Z",
    ...over,
  };
};

const agent = (over: Partial<AgentRow> = {}): AgentRow => ({
  id: "codex",
  label: "Codex",
  url: "https://example.com/get-codex",
  installed: true,
  ...over,
});

function fakeTerminals(over: Partial<Terminals> = {}): Terminals {
  return {
    getSnapshot: () => ({ ready: true, supported: true, windowsBuild: null, rows: [] }),
    subscribe: () => () => {},
    agents: vi.fn().mockResolvedValue([]),
    start: vi.fn().mockResolvedValue({ terminalId: "term-1" }),
    close: vi.fn().mockReturnValue(true),
    ...over,
  };
}

const settle = () => act(async () => {});
const show = (props: Partial<Parameters<typeof TerminalLaunch>[0]> = {}) =>
  render(
    <TerminalLaunch
      terminals={props.terminals ?? fakeTerminals()}
      folders={props.folders ?? [folder()]}
      initialFolderId={props.initialFolderId ?? null}
      onStarted={props.onStarted ?? vi.fn()}
      onOpenUrl={props.onOpenUrl ?? vi.fn()}
    />,
  );

describe("TerminalLaunch", () => {
  test("no folders shows its words, not the form", () => {
    show({ folders: [] });
    expect(
      screen.getByText(
        "Add a trusted code folder in Settings › Workspaces and Vault to start a terminal.",
      ),
    ).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });

  test("the initial folder wins, and Run in lists only that folder's ready worktrees", () => {
    const onlyB = worktree({ workspace_id: B, state: "ready" });
    act(() => {
      noteWorktree(worktree({ workspace_id: A, state: "ready" }));
      noteWorktree(worktree({ workspace_id: A, state: "creating" }));
      noteWorktree(onlyB);
    });
    show({
      folders: [
        folder({ workspace_id: A, name: "Alpha" }),
        folder({ workspace_id: B, name: "Bravo" }),
      ],
      initialFolderId: B,
    });
    expect((screen.getByLabelText("Folder") as HTMLSelectElement).value).toBe(B);
    const options = [...screen.getByLabelText("Run in").querySelectorAll("option")];
    expect(options.map((option) => option.textContent)).toEqual([
      "This folder",
      `${onlyB.branch} (worktree)`,
    ]);
  });

  test("the program list is Shell then installed agents in server order; missing ones offer Get", async () => {
    const missing = agent({
      id: "gemini",
      label: "Gemini",
      url: "https://example.com/get-gemini",
      installed: false,
    });
    const codex = agent({ id: "codex", label: "Codex", installed: true });
    const claude = agent({ id: "claude-code", label: "Claude Code", installed: true });
    const onOpenUrl = vi.fn();
    show({
      terminals: fakeTerminals({ agents: vi.fn().mockResolvedValue([missing, codex, claude]) }),
      onOpenUrl,
    });
    await settle();
    const options = [...screen.getByLabelText("Program").querySelectorAll("option")];
    expect(options.map((option) => option.textContent)).toEqual(["Shell", "Codex", "Claude Code"]);
    expect(screen.getByText("More agents")).toBeTruthy();
    expect(
      screen.getByText("Not found on VIKI Agent's PATH. Install one, then start it here."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Get Gemini" }));
    expect(onOpenUrl).toHaveBeenCalledWith("https://example.com/get-gemini");
  });

  test("the loading note shows until agents resolve; Program offers only Shell meanwhile", async () => {
    let resolveAgents: (rows: AgentRow[]) => void = () => {};
    const agents = vi.fn(
      () =>
        new Promise<AgentRow[]>((resolve) => {
          resolveAgents = resolve;
        }),
    );
    show({ terminals: fakeTerminals({ agents }) });
    expect(screen.getByText("Looking for installed agents…")).toBeTruthy();
    expect(
      [...screen.getByLabelText("Program").querySelectorAll("option")].map(
        (option) => option.textContent,
      ),
    ).toEqual(["Shell"]);
    expect(screen.queryByText("More agents")).toBeNull();
    resolveAgents([]);
    await settle();
    expect(screen.queryByText("Looking for installed agents…")).toBeNull();
  });

  test("Start sends the chosen folder, worktree and program; busy shows Starting… until it resolves", async () => {
    const wt = worktree({ workspace_id: A, state: "ready" });
    act(() => noteWorktree(wt));
    let finish: (value: { terminalId: string }) => void = () => {};
    const start = vi.fn(
      () =>
        new Promise<{ terminalId: string }>((resolve) => {
          finish = resolve;
        }),
    );
    const onStarted = vi.fn();
    show({
      terminals: fakeTerminals({
        start,
        agents: vi
          .fn()
          .mockResolvedValue([agent({ id: "codex", label: "Codex", installed: true })]),
      }),
      folders: [folder({ workspace_id: A })],
      onStarted,
    });
    await settle();
    fireEvent.change(screen.getByLabelText("Run in"), { target: { value: wt.worktree_id } });
    fireEvent.change(screen.getByLabelText("Program"), { target: { value: "codex" } });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    const busy = screen.getByRole("button", { name: "Starting…" }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    expect(start).toHaveBeenCalledWith({
      workspaceId: A,
      worktreeId: wt.worktree_id,
      agent: "codex",
      cols: 120,
      rows: 30,
    });
    finish({ terminalId: "term-9" });
    await settle();
    expect(onStarted).toHaveBeenCalledWith("term-9");
  });

  test("a worktree that stops being ready falls back to the folder when Start is sent", async () => {
    const wt = worktree({ workspace_id: A, state: "ready" });
    act(() => noteWorktree(wt));
    const start = vi.fn().mockResolvedValue({ terminalId: "term-1" });
    show({ terminals: fakeTerminals({ start }), folders: [folder({ workspace_id: A })] });
    fireEvent.change(screen.getByLabelText("Run in"), { target: { value: wt.worktree_id } });
    act(() => noteWorktree({ ...wt, state: "removing" }));
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await settle();
    expect(start).toHaveBeenCalledWith(expect.objectContaining({ worktreeId: null }));
  });

  test("a code with a terminals.refusal row shows that row's words", async () => {
    const start = vi.fn().mockResolvedValue({ code: "overloaded" });
    show({ terminals: fakeTerminals({ start }) });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("Busy; try again in a moment.");
  });

  test("a code with no terminals.refusal row falls back to the Workbench launcher's words", async () => {
    const start = vi.fn().mockResolvedValue({ code: "trust_required" });
    show({ terminals: fakeTerminals({ start }) });
    fireEvent.click(screen.getByRole("button", { name: "Start" }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe(terminalRefusal("trust_required"));
  });
});
