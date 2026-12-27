import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { WorktreeJson } from "../../clients/code/rootsApi";
import type { AgentRow } from "../../state/terminalProtocol";
import { NewTerminalMenu, type NewTerminalMenuProps } from "./NewTerminalMenu";

const A = "00000000-0000-4000-8000-0000000000a1";
const B = "00000000-0000-4000-8000-0000000000b1";

afterEach(cleanup);

const folder = (id: string, name: string): WorkspaceJson =>
  ({
    workspace_id: id,
    kind: "code",
    name,
    policy: "ordinary",
    persistent: true,
    root: "x",
    root_available: true,
  }) as WorkspaceJson;

const tree = (id: string, ws: string, branch: string): WorktreeJson =>
  ({ worktree_id: id, workspace_id: ws, branch, state: "ready" }) as WorktreeJson;

const agent = (over: Partial<AgentRow> = {}): AgentRow => ({
  id: "codex",
  label: "Codex",
  url: "https://example.com/get-codex",
  installed: true,
  ...over,
});

const settle = () => act(async () => {});

function show(over: Partial<NewTerminalMenuProps> = {}, rows: AgentRow[] = []) {
  const props: NewTerminalMenuProps = {
    terminals: { agents: vi.fn().mockResolvedValue(rows) },
    folders: [folder(A, "Alpha"), folder(B, "Bravo")],
    worktrees: [tree("t1", A, "feat-x")],
    initial: { place: null, program: null },
    onStart: vi.fn(),
    onOpenUrl: vi.fn(),
    onOpenSettings: vi.fn(),
    ...over,
  };
  const view = render(<NewTerminalMenu {...props} />);
  return { props, view };
}

const openMenu = async () => {
  fireEvent.pointerDown(screen.getByRole("button", { name: "New terminal" }), {
    button: 0,
    ctrlKey: false,
  });
  await settle();
};

// The label span only: a letter tile (an id with no icon) is decorative text beside it.
const names = () =>
  screen
    .getAllByRole("menuitem")
    .map((el) => el.querySelector(".new-terminal-label")?.textContent ?? el.textContent);

describe("NewTerminalMenu", () => {
  test("the trigger is a button named New terminal that names the shortcut", () => {
    show();
    const button = screen.getByRole("button", { name: "New terminal" });
    // The terminal icon, then the caret: the name is the label, never drawn text.
    expect(button.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    expect(button.textContent).toBe("▾");
    expect(button.getAttribute("title")).toMatch(/^New terminal \((Alt\+Shift\+N|⌥⇧N)\)$/);
  });

  test("the trigger shows the mark of the program started last, the terminal glyph otherwise", () => {
    const trigger = () => screen.getByRole("button", { name: "New terminal" });
    show({ initial: { place: null, program: "codex" } });
    expect(trigger().querySelector('img[src="/logos/agents/codex.svg"]')).not.toBeNull();
    expect(trigger().querySelector("svg.ico")).toBeNull();
    cleanup();
    for (const program of [null, "shell"]) {
      show({ initial: { place: null, program } });
      expect(trigger().querySelector("svg.ico")).not.toBeNull();
      expect(trigger().querySelector("img")).toBeNull();
      expect(trigger().getAttribute("aria-label")).toBe("New terminal");
      cleanup();
    }
  });

  test("each item leads with its icon and keeps its name", async () => {
    const rows = [
      agent({ id: "codex", label: "Codex" }),
      agent({ id: "gemini", label: "Gemini", installed: false }),
    ];
    show({}, rows);
    await openMenu();
    const shell = screen.getByRole("menuitem", { name: "Shell" });
    expect(shell.querySelector("svg.ico")).not.toBeNull();
    expect(shell.querySelector(".new-terminal-label")?.textContent).toBe("Shell");
    const codex = screen.getByRole("menuitem", { name: "Codex" });
    expect(codex.querySelector('img[src="/logos/agents/codex.svg"]')).not.toBeNull();
    expect(codex.querySelector(".new-terminal-label")?.textContent).toBe("Codex");
    fireEvent.click(screen.getByRole("menuitem", { name: "More agents" }));
    const get = screen.getByRole("menuitem", { name: "Get Gemini" });
    expect(get.querySelector('img[src="/logos/agents/gemini.png"]')).not.toBeNull();
    expect(get.querySelector(".new-terminal-label")?.textContent).toBe("Get Gemini");
    expect(screen.getByRole("menuitem", { name: "More agents" }).querySelector("img")).toBeNull();
  });

  test("no trusted project shows the note and one item that opens Projects", async () => {
    const { props } = show({ folders: [] });
    await openMenu();
    expect(
      screen.getByText(
        "Open an ordinary or protected vault, or add a trusted project. Read-only vaults cannot run terminals.",
      ),
    ).toBeTruthy();
    expect(names()).toEqual(["Open Projects"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "Open Projects" }));
    expect(props.onOpenSettings).toHaveBeenCalledOnce();
    expect(props.onStart).not.toHaveBeenCalled();
  });

  test("items are Shell, installed agents in server order, More agents, then Run in; Get opens the link", async () => {
    const rows = [
      agent({
        id: "gemini",
        label: "Gemini",
        url: "https://example.com/get-gemini",
        installed: false,
      }),
      agent({ id: "codex", label: "Codex" }),
      agent({ id: "claude-code", label: "Claude Code" }),
    ];
    const { props } = show({}, rows);
    await openMenu();
    expect(names()).toEqual(["Shell", "Codex", "Claude Code", "More agents", "Run in: Alpha"]);
    fireEvent.click(screen.getByRole("menuitem", { name: "More agents" }));
    expect(
      screen.getByText("Not found on VIKI Agent's PATH. Install one, then start it here."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Get Gemini" }));
    expect(props.onOpenUrl).toHaveBeenCalledWith("https://example.com/get-gemini");
  });

  test("the loading note shows until agents resolve", async () => {
    let resolve: (rows: AgentRow[]) => void = () => {};
    const agents = vi.fn(
      () =>
        new Promise<AgentRow[]>((done) => {
          resolve = done;
        }),
    );
    show({ terminals: { agents } });
    await openMenu();
    expect(screen.getByText("Looking for installed agents…")).toBeTruthy();
    expect(names()).toEqual(["Shell", "Run in: Alpha"]);
    resolve([agent()]);
    await settle();
    expect(screen.queryByText("Looking for installed agents…")).toBeNull();
    expect(names()).toContain("Codex");
  });

  test("no answer says the agents could not be read, and keeps a list read before", async () => {
    const agents = vi.fn<NewTerminalMenuProps["terminals"]["agents"]>().mockResolvedValue(null);
    show({ terminals: { agents }, initial: { place: null, program: "codex" } });
    const close = async () => {
      fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
      await settle();
    };
    await openMenu();
    expect(screen.queryByText("Looking for installed agents…")).toBeNull();
    expect(screen.getByText(/The installed agents could not be read/)).toBeTruthy();
    await close();
    agents.mockResolvedValueOnce([agent()]);
    await openMenu();
    expect(names()).toContain("Codex");
    await close();
    await openMenu();
    expect(names()).toContain("Codex");
    expect(screen.queryByText(/could not be read/)).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Codex" }));
  });

  test("choosing a program sends it with the place Run in shows, and closes the menu", async () => {
    const { props } = show(
      { initial: { place: { workspaceId: B, worktreeId: null }, program: null } },
      [agent()],
    );
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Codex" }));
    expect(props.onStart).toHaveBeenCalledExactlyOnceWith("codex", {
      workspaceId: B,
      worktreeId: null,
    });
    await settle();
    expect(screen.queryByRole("menu")).toBeNull();
  });

  test("Run in switches to the vault without offering a project checkout or worktree there", async () => {
    const vault = { ...folder(B, "VIKI"), kind: "vault" as const, policy: "protected" as const };
    const { props } = show(
      {
        folders: [folder(A, "Alpha"), vault],
        vaultId: B,
        worktrees: [tree("unexpected", B, "invalid")],
        initial: { place: { workspaceId: A, worktreeId: null }, program: null },
      },
      [agent({ id: "copilot", label: "GitHub Copilot CLI" })],
    );
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Run in: Alpha" }));
    expect(screen.queryByRole("menuitemradio", { name: "invalid" })).toBeNull();
    expect(screen.getAllByRole("menuitemradio", { name: "Main checkout" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("menuitemradio", { name: "VIKI (active vault)" }));
    await settle();
    expect(screen.getByText(/your account permissions/)).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "GitHub Copilot CLI" }));
    expect(props.onStart).toHaveBeenCalledExactlyOnceWith("copilot", {
      workspaceId: B,
      worktreeId: null,
    });
  });

  test("a vault that disappears after selection does not redirect the start to a project", async () => {
    const vault = { ...folder(B, "VIKI"), kind: "vault" as const, policy: "protected" as const };
    const { props, view } = show({
      folders: [folder(A, "Alpha"), vault],
      vaultId: B,
      initial: { place: { workspaceId: A, worktreeId: null }, program: null },
    });
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Run in: Alpha" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "VIKI (active vault)" }));
    await settle();
    view.rerender(<NewTerminalMenu {...props} folders={[folder(A, "Alpha")]} />);
    expect(screen.getByRole("alert").textContent).toContain("location changed");
    expect(screen.queryByRole("menuitem", { name: "Shell" })).toBeNull();
    expect(props.onStart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Choose a folder" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Main checkout" }));
    await settle();
    fireEvent.click(screen.getByRole("menuitem", { name: "Shell" }));
    expect(props.onStart).toHaveBeenCalledExactlyOnceWith("shell", {
      workspaceId: A,
      worktreeId: null,
    });
  });

  test("changing Run in keeps the menu open and the next start uses it", async () => {
    const { props } = show({}, [agent()]);
    await openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: "Run in: Alpha" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "feat-x" }));
    await settle();
    expect(screen.getByRole("menuitem", { name: "Run in: Alpha · feat-x" })).toBeTruthy();
    expect(props.onStart).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("menuitem", { name: "Shell" }));
    expect(props.onStart).toHaveBeenCalledExactlyOnceWith("shell", {
      workspaceId: A,
      worktreeId: "t1",
    });
  });

  test("the item for the initial program has focus once it is listed; Shell when there is none", async () => {
    show({ initial: { place: null, program: "codex" } }, [agent()]);
    await openMenu();
    expect(document.activeElement?.textContent).toBe("Codex");
    cleanup();
    show({}, [agent()]);
    await openMenu();
    expect(document.activeElement?.textContent).toBe("Shell");
  });

  test("a controlled menu opens from its open prop and reports closing", async () => {
    const onOpenChange = vi.fn();
    function Host() {
      const [open, setOpen] = useState(false);
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>
            shortcut
          </button>
          <NewTerminalMenu
            terminals={{ agents: vi.fn().mockResolvedValue([]) }}
            folders={[folder(A, "Alpha")]}
            worktrees={[]}
            initial={{ place: null, program: null }}
            open={open}
            onOpenChange={(next) => {
              onOpenChange(next);
              setOpen(next);
            }}
            onStart={vi.fn()}
            onOpenUrl={vi.fn()}
            onOpenSettings={vi.fn()}
          />
        </>
      );
    }
    render(<Host />);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "shortcut" }));
    await settle();
    expect(screen.getByRole("menu")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Shell" }));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  test("agent and folder names render as text, not markup", async () => {
    show({ folders: [folder(A, "<b>Alpha</b>")] }, [agent({ label: "<i>Codex</i>" })]);
    await openMenu();
    expect(screen.getByText("<i>Codex</i>").tagName).not.toBe("I");
    expect(screen.getByRole("menuitem", { name: "Run in: <b>Alpha</b>" })).toBeTruthy();
  });

  test("inside a rail drawer the menu and its submenus open in the drawer, right after mount", async () => {
    const drawer = document.createElement("div");
    drawer.className = "rail-drawer";
    document.body.append(drawer);
    const rows = [agent({ id: "gemini", label: "Gemini", installed: false })];
    render(
      <NewTerminalMenu
        terminals={{ agents: vi.fn().mockResolvedValue(rows) }}
        folders={[folder(A, "Alpha")]}
        worktrees={[]}
        initial={{ place: null, program: null }}
        onStart={vi.fn()}
        onOpenUrl={vi.fn()}
        onOpenSettings={vi.fn()}
      />,
      { container: drawer.appendChild(document.createElement("div")) },
    );
    await openMenu();
    expect(drawer.contains(screen.getByRole("menu"))).toBe(true);
    fireEvent.click(screen.getByRole("menuitem", { name: "More agents" }));
    expect(drawer.contains(screen.getByRole("menuitem", { name: "Get Gemini" }))).toBe(true);
    fireEvent.click(screen.getByRole("menuitem", { name: "Run in: Alpha" }));
    expect(drawer.contains(screen.getByRole("menuitemradio", { name: "Main checkout" }))).toBe(
      true,
    );
    drawer.remove();
  });
});
