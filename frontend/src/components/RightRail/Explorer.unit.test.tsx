import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  type ChangeEntry,
  type CodeApi,
  CodeApiError,
  type CodeChanges,
  type TreeEntry,
} from "../../clients/code/codeApi";
import type { NativeAssetsApi, NativeCatalog } from "../../clients/profiles/nativeAssetsApi";
import { dropBuffer, putBuffer } from "../../state/codeBuffers";
import * as tree from "../../state/explorerTree";
import { chatMarks } from "../../state/explorerTree";
import { explorerViews, type ViewInput } from "../../state/explorerViews";
import type { VaultApi } from "../../state/vaultApi";
import { Explorer, type ExplorerProps } from "./Explorer";

vi.mock("../../state/explorerTree", async (original) => {
  const actual = await original<typeof import("../../state/explorerTree")>();
  return { ...actual, flattenRows: vi.fn(actual.flattenRows) };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const file = (name: string): TreeEntry => ({ name, type: "file", size: 1 });
const dir = (name: string): TreeEntry => ({ name, type: "dir", size: null });
const change = (path: string, worktree: ChangeEntry["worktree"] = "M"): ChangeEntry => ({
  path,
  orig_path: null,
  index: ".",
  worktree,
  kind: "tracked",
  private: false,
});
const changed = (...entries: ChangeEntry[]): CodeChanges => ({
  state: "ready",
  branch: "main",
  head: null,
  detached: false,
  upstream: null,
  ahead: null,
  behind: null,
  entries,
  truncated: false,
});

interface FakeCode {
  api: CodeApi;
  tree: ReturnType<typeof vi.fn>;
  changes: ReturnType<typeof vi.fn>;
  search: ReturnType<typeof vi.fn>;
}
function fakeCode(
  folders: Record<string, TreeEntry[] | "fail" | { truncated: TreeEntry[] }>,
  changes: CodeChanges = changed(),
  hits: string[] = [],
): FakeCode {
  const treeFn = vi.fn(async (_id: string, path: string) => {
    const found = folders[path];
    if (found === "fail") throw new CodeApiError("unavailable");
    if (found === undefined) throw new CodeApiError("not_found");
    if (Array.isArray(found)) return { path, entries: found, truncated: false };
    return { path, entries: found.truncated, truncated: true };
  });
  const changesFn = vi.fn(async () => changes);
  const searchFn = vi.fn(async () => ({ hits, truncated: false }));
  return {
    api: { tree: treeFn, changes: changesFn, search: searchFn } as unknown as CodeApi,
    tree: treeFn,
    changes: changesFn,
    search: searchFn,
  };
}

// The repo carries no user-event package: fireEvent plus a flush is the whole of these gestures.
const user = {
  async click(element: Element) {
    fireEvent.click(element);
    await flush();
  },
  async type(element: Element, text: string) {
    const input = element as HTMLInputElement;
    fireEvent.change(input, { target: { value: input.value + text } });
    await flush();
  },
  async hover(element: Element) {
    fireEvent.mouseEnter(element);
    await flush();
  },
  async unhover(element: Element) {
    fireEvent.mouseLeave(element);
    await flush();
  },
  async clear(element: Element) {
    fireEvent.change(element, { target: { value: "" } });
    await flush();
  },
  async enter(element: Element) {
    fireEvent.keyDown(element, { key: "Enter" });
    await flush();
  },
};

const flush = () =>
  act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });

const CHAT_ALL: ViewInput = { chat: true, project: true, vault: true, bot: true };

const chatData = {
  workspaceId: "w1",
  name: "viki-agent",
  trusted: true,
  available: true,
  marks: null,
  worktree: null,
};

function build(over: Partial<ExplorerProps> = {}): ExplorerProps {
  const { api } = fakeCode({ "": [dir("src"), file("a.ts")], src: [file("b.ts")] });
  return {
    shown: true,
    cue: "c0",
    views: explorerViews(CHAT_ALL),
    choice: { view: "chat", changedOnly: false },
    onChoice: vi.fn(),
    chat: chatData,
    project: null,
    vault: null,
    bot: null,
    codeApi: api,
    current: null,
    hint: false,
    onOpen: vi.fn(),
    onOpenWorktree: vi.fn(),
    onOpenProject: vi.fn(),
    onOpenSkills: vi.fn(),
    onOpenMemory: vi.fn(),
    onVaultRead: vi.fn(),
    ...over,
  };
}

async function mount(over: Partial<ExplorerProps> = {}) {
  const props = build(over);
  const view = render(<Explorer {...props} />);
  await flush();
  return { props, ...view };
}

describe("the view switch", () => {
  test("a group of four buttons, the one in front pressed", async () => {
    await mount();
    const group = screen.getByRole("group", { name: "Explorer view" });
    const buttons = within(group).getAllByRole("button");
    expect(buttons.map((b) => b.textContent)).toEqual(["This chat", "Project", "Vault", "Bot"]);
    expect(buttons.map((b) => b.getAttribute("aria-pressed"))).toEqual([
      "true",
      "false",
      "false",
      "false",
    ]);
  });

  test("the switch offers only views this conversation can open", async () => {
    await mount({ views: explorerViews({ ...CHAT_ALL, bot: false }) });
    expect(screen.queryByRole("button", { name: "Bot" })).toBeNull();
    expect(screen.getByRole("button", { name: "Vault" })).toBeTruthy();
  });

  test("a view that applies reports the choice", async () => {
    const onChoice = vi.fn();
    await mount({ onChoice });
    await user.click(screen.getByRole("button", { name: "Vault" }));
    expect(onChoice).toHaveBeenCalledWith({ view: "vault" });
  });

  test("Changed only is a pressed toggle that reports the choice", async () => {
    const onChoice = vi.fn();
    await mount({ onChoice });
    const toggle = screen.getByRole("button", { name: "Changed only" });
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    await user.click(toggle);
    expect(onChoice).toHaveBeenCalledWith({ changedOnly: true });
  });

  test("with no view the Explorer says there is nothing to browse and draws no switch", async () => {
    await mount({
      choice: { view: null, changedOnly: false },
      views: explorerViews({ ...CHAT_ALL, chat: false, project: false, vault: false, bot: false }),
    });
    expect(screen.getByText("Nothing to browse in this chat.")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Explorer view" })).toBeNull();
  });
});

describe("This chat", () => {
  test("lists the folder, and a folder expands with one tree read and collapses", async () => {
    const { props } = await mount();
    const api = props.codeApi as unknown as FakeCode["api"];
    expect(screen.getByText("viki-agent")).toBeTruthy();
    const src = screen.getByRole("button", { name: "src" });
    expect(src.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("button", { name: "b.ts" })).toBeNull();
    const reads = (api.tree as unknown as ReturnType<typeof vi.fn>).mock.calls.length;
    await user.click(src);
    await flush();
    expect(src.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("button", { name: "b.ts" })).toBeTruthy();
    expect((api.tree as unknown as ReturnType<typeof vi.fn>).mock.calls.length).toBe(reads + 1);
    await user.click(src);
    expect(screen.queryByRole("button", { name: "b.ts" })).toBeNull();
    expect(src.getAttribute("aria-expanded")).toBe("false");
  });

  test("reads nothing while hidden and the root plus changes once shown", async () => {
    const code = fakeCode({ "": [file("a.ts")] });
    const props = build({ codeApi: code.api, shown: false });
    const { rerender } = render(<Explorer {...props} />);
    await flush();
    expect(code.tree).not.toHaveBeenCalled();
    expect(code.changes).not.toHaveBeenCalled();
    rerender(<Explorer {...props} shown />);
    await flush();
    expect(code.tree).toHaveBeenCalledTimes(1);
    expect(code.changes).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "a.ts" })).toBeTruthy();
  });

  test("a worktree chat shows the main checkout, D-1's line and no chat marks", async () => {
    const onOpenWorktree = vi.fn();
    await mount({
      onOpenWorktree,
      chat: {
        ...chatData,
        marks: chatMarks(["a.ts"], []),
        worktree: { workspaceId: "w1", worktreeId: "wt1", name: "fix-login" },
      },
    });
    expect(screen.getByText("viki-agent · main checkout")).toBeTruthy();
    expect(
      screen.getByText(
        "This chat works in fix-login. The tree below is the project's main checkout; the worktree's changes are on its page.",
      ),
    ).toBeTruthy();
    const a = screen.getByRole("button", { name: "a.ts" });
    expect(a.parentElement?.querySelector(".work-row-dot")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Open worktree" }));
    expect(onOpenWorktree).toHaveBeenCalledWith("w1", "wt1");
  });

  test("an untrusted folder says why it shows no changes; a trusted one says nothing", async () => {
    const line = "Trust this project to see its changes.";
    const first = await mount({ chat: { ...chatData, trusted: false } });
    expect(screen.getByText(line)).toBeTruthy();
    first.unmount();
    await mount();
    expect(screen.queryByText(line)).toBeNull();
  });

  test("a folder drawn open by Changed only or Find uses the open-folder glyph, a closed one the closed glyph", async () => {
    const folders = { "": [dir("src"), file("a.ts")], src: [file("b.ts")] };
    const glyph = () =>
      screen
        .getByText("src")
        .closest(".explorer-row")
        ?.querySelector(".explorer-ico path")
        ?.getAttribute("d") ?? null;
    const closed = await mount({ codeApi: fakeCode(folders).api });
    const closedGlyph = glyph();
    closed.unmount();
    const drawn = await mount({
      codeApi: fakeCode(folders, changed(change("src/b.ts"))).api,
      choice: { view: "chat", changedOnly: true },
    });
    expect(screen.getByText("src").closest(".is-static")).toBeTruthy();
    expect(glyph()).not.toBe(closedGlyph);
    drawn.unmount();
    // An expanded folder in the plain tree draws the same open glyph as a static one.
    await mount({ codeApi: fakeCode(folders).api });
    await user.click(screen.getByRole("button", { name: "src" }));
    const expandedGlyph = glyph();
    expect(expandedGlyph).not.toBe(closedGlyph);
    cleanup();
    await mount({
      codeApi: fakeCode(folders, changed(change("src/b.ts"))).api,
      choice: { view: "chat", changedOnly: true },
    });
    expect(glyph()).toBe(expandedGlyph);
  });
});

describe("marks", () => {
  test("a letter, the dot and the ring carry words in the row's description", async () => {
    const code = fakeCode(
      { "": [file("a.ts"), file("b.ts"), file("c.ts"), file("d.ts")] },
      changed(change("a.ts", "M"), change("b.ts", "D")),
    );
    await mount({
      codeApi: code.api,
      chat: { ...chatData, marks: chatMarks(["a.ts"], ["c.ts"]) },
    });
    const a = screen.getByRole("button", { name: "a.ts" });
    expect(a.getAttribute("aria-describedby")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "a.ts", description: "Changed in this chat, Modified" }),
    ).toBe(a);
    expect(a.parentElement?.querySelector(".work-row-dot")).not.toBeNull();
    expect(a.parentElement?.querySelector(".work-row-letter")?.textContent).toBe("M");
    expect(screen.getByRole("button", { name: "b.ts", description: "Deleted" })).toBeTruthy();
    const c = screen.getByRole("button", { name: "c.ts", description: "Read in this chat" });
    expect(c.parentElement?.querySelector(".explorer-read")).not.toBeNull();
    expect(
      screen.getByRole("button", { name: "d.ts" }).getAttribute("aria-describedby"),
    ).toBeNull();
  });

  test("a rename reads as Renamed, not Modified", async () => {
    const code = fakeCode(
      { "": [file("new.ts")] },
      changed({ ...change("new.ts", "."), index: "R", orig_path: "old.ts" }),
    );
    await mount({ codeApi: code.api });
    expect(screen.getByRole("button", { name: "new.ts", description: "Renamed" })).toBeTruthy();
  });

  test("the legend names the marks", async () => {
    await mount();
    expect(screen.getByText("changed in this chat")).toBeTruthy();
    expect(screen.getByText("read")).toBeTruthy();
    expect(screen.getByText("Modified")).toBeTruthy();
    expect(screen.getByText("Added")).toBeTruthy();
  });
});

describe("opening", () => {
  test("click previews, double click keeps, Enter keeps; a lettered file asks for its diff", async () => {
    const code = fakeCode({ "": [file("a.ts"), file("z.ts")] }, changed(change("a.ts")));
    const { props } = await mount({ codeApi: code.api });
    const onOpen = props.onOpen as ReturnType<typeof vi.fn>;
    const a = screen.getByRole("button", { name: "a.ts" });
    const z = screen.getByRole("button", { name: "z.ts" });
    await user.click(a);
    expect(onOpen).toHaveBeenLastCalledWith(
      { workspaceId: "w1", ref: "a.ts", diff: true },
      "preview",
    );
    onOpen.mockClear();
    fireEvent.doubleClick(z);
    expect(onOpen).toHaveBeenCalledWith({ workspaceId: "w1", ref: "z.ts", diff: false }, "keep");
    onOpen.mockClear();
    await user.enter(z);
    expect(onOpen).toHaveBeenCalledTimes(1);
    expect(onOpen).toHaveBeenCalledWith({ workspaceId: "w1", ref: "z.ts", diff: false }, "keep");
  });

  test("the row of the open file is aria-current", async () => {
    await mount({ current: { workspaceId: "w1", ref: "a.ts" } });
    expect(screen.getByRole("button", { name: "a.ts" }).getAttribute("aria-current")).toBe("true");
    expect(screen.getByRole("button", { name: "src" }).getAttribute("aria-current")).toBeNull();
  });

  test("the click hint shows only when the prop says so", async () => {
    const hinted = await mount({ hint: true });
    expect(screen.getByText("Click previews a file as a tab. Double-click keeps it.")).toBeTruthy();
    hinted.unmount();
    await mount({ hint: false });
    expect(screen.queryByText("Click previews a file as a tab. Double-click keeps it.")).toBeNull();
  });
});

describe("Project", () => {
  const worktrees = [
    { workspaceId: "w1", worktreeId: "wt1", name: "fix-login", note: "Working", here: true },
    {
      workspaceId: "w1",
      worktreeId: "wt2",
      name: "dark-mode",
      note: "Ready to merge",
      here: false,
    },
  ];
  const project = {
    workspaceId: "w1",
    name: "viki-agent",
    trusted: true,
    available: true,
    marks: null,
    main: { branch: "main", changes: 0, truncated: false },
    worktrees,
  };

  test("one worktree reads in the singular", async () => {
    await mount({
      choice: { view: "project", changedOnly: false },
      project: { ...project, worktrees: worktrees.slice(0, 1) },
    });
    expect(screen.getByText("viki-agent · main checkout, 1 worktree")).toBeTruthy();
  });

  test("the main checkout with its tree, then one row per worktree; a worktree opens its page", async () => {
    const onOpenWorktree = vi.fn();
    await mount({ choice: { view: "project", changedOnly: false }, project, onOpenWorktree });
    expect(screen.getByText("viki-agent · main checkout, 2 worktrees")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "main checkout", description: "main · clean" }),
    ).toBeTruthy();
    // The branch is its own span so a narrow rail can drop it and keep the count.
    expect(
      screen.getByRole("button", { name: "main checkout" }).querySelector(".explorer-branch")
        ?.textContent,
    ).toBe("main · ");
    expect(screen.getByRole("button", { name: "a.ts" })).toBeTruthy();
    const here = screen.getByRole("button", { name: "fix-login" });
    expect(here.textContent).toContain("Working");
    expect(here.textContent).toContain("here");
    await user.click(screen.getByRole("button", { name: "dark-mode" }));
    expect(onOpenWorktree).toHaveBeenCalledWith("w1", "wt2");
  });

  test("changes on the main checkout read as a count", async () => {
    await mount({
      choice: { view: "project", changedOnly: false },
      project: { ...project, main: { branch: "main", changes: 3, truncated: false } },
    });
    expect(
      screen.getByRole("button", { name: "main checkout", description: "main · 3 changed" }),
    ).toBeTruthy();
  });

  test("an untrusted project shows the trust line and Open in Projects and reads no tree", async () => {
    const code = fakeCode({ "": [file("a.ts")] });
    const onOpenProject = vi.fn();
    await mount({
      codeApi: code.api,
      choice: { view: "project", changedOnly: false },
      project: { ...project, trusted: false },
      onOpenProject,
    });
    expect(screen.getByText("Trust this project to work in it.")).toBeTruthy();
    expect(code.tree).not.toHaveBeenCalled();
    await user.click(screen.getByRole("button", { name: "Open in Projects" }));
    expect(onOpenProject).toHaveBeenCalledWith("w1");
  });

  test("a protected project says that it can't be trusted", async () => {
    await mount({
      codeApi: fakeCode({ "": [] }).api,
      choice: { view: "project", changedOnly: false },
      project: { ...project, trusted: false, guarded: true },
    });
    expect(screen.getByText(/This project is protected/)).toBeTruthy();
    expect(screen.queryByText("Trust this project to work in it.")).toBeNull();
  });

  test("a project folder that is gone says so and reads no tree", async () => {
    const code = fakeCode({ "": [file("a.ts")] });
    await mount({
      codeApi: code.api,
      choice: { view: "project", changedOnly: false },
      project: { ...project, available: false },
    });
    expect(screen.getByText("Folder not found")).toBeTruthy();
    expect(code.tree).not.toHaveBeenCalled();
  });

  test("Changed only hides the worktree rows, and the main checkout is no toggle", async () => {
    await mount({
      choice: { view: "project", changedOnly: true },
      project,
    });
    expect(screen.queryByRole("button", { name: "fix-login" })).toBeNull();
    // A press would change nothing on screen and still fold the row for later.
    expect(screen.getByText("main checkout")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "main checkout" })).toBeNull();
  });
});

describe("Vault", () => {
  const raw = (refs: string[], extra: Record<string, unknown> = {}) => ({
    entries: refs.map((ref) => ({ ref })),
    partial: false,
    partial_reasons: [],
    omitted: 0,
    ...extra,
  });
  function vaultApi(body: Record<string, unknown> | "fail") {
    return {
      entries: vi.fn(async () => {
        if (body === "fail") throw new Error("down");
        return body;
      }),
    } as unknown as Pick<VaultApi, "entries">;
  }
  const vault = (api: Pick<VaultApi, "entries">, over = {}) => ({
    workspaceId: "v1",
    name: "VIKI vault",
    api,
    letters: new Map([["10-projects/tasks.md", "M" as const]]),
    changes: "listed" as const,
    marks: chatMarks(["10-projects/tasks.md"], []),
    ...over,
  });
  const notes = ["10-projects/tasks.md", "10-projects/plan.md", "Home.md"];

  test("changing vaults without a new cue reads the new vault", async () => {
    const api = vaultApi(raw(notes));
    const { props, rerender } = await mount({
      choice: { view: "vault", changedOnly: false },
      vault: vault(api),
    });
    expect(api.entries).toHaveBeenCalledTimes(1);
    rerender(<Explorer {...props} vault={vault(api, { workspaceId: "v2" })} />);
    await flush();
    expect(vi.mocked(api.entries).mock.calls.map(([id]) => id)).toEqual(["v1", "v2"]);
  });

  test("notes in folders from one entries read, with App told once", async () => {
    const api = vaultApi(raw(notes));
    const onVaultRead = vi.fn();
    const { props } = await mount({
      choice: { view: "vault", changedOnly: false },
      vault: vault(api),
      onVaultRead,
    });
    expect(screen.getByText("VIKI vault")).toBeTruthy();
    expect(api.entries).toHaveBeenCalledTimes(1);
    expect(onVaultRead).toHaveBeenCalledTimes(1);
    const folder = screen.getByRole("button", { name: "10-projects" });
    expect(screen.getByRole("button", { name: "Home.md" })).toBeTruthy();
    await user.click(folder);
    const task = screen.getByRole("button", {
      name: "tasks.md",
      description: "Changed in this chat, Modified",
    });
    await user.click(task);
    expect(props.onOpen).toHaveBeenCalledWith(
      { workspaceId: "v1", ref: "10-projects/tasks.md", diff: true },
      "preview",
    );
  });

  test("a partial read says how many notes are shown and how many are not", async () => {
    await mount({
      choice: { view: "vault", changedOnly: false },
      vault: vault(vaultApi(raw(notes, { partial: true, omitted: 7 }))),
    });
    expect(screen.getByText("Showing 3 notes; 7 more not listed.")).toBeTruthy();
  });

  test("a filter over a partial read says so beside its empty line", async () => {
    await mount({
      choice: { view: "vault", changedOnly: false },
      vault: vault(vaultApi(raw(notes, { partial: true, omitted: 7 }))),
    });
    await user.type(screen.getByRole("textbox", { name: "Find a file" }), "zzz");
    expect(screen.getByText("No file matches.")).toBeTruthy();
    expect(screen.getByText("Showing 3 notes; 7 more not listed.")).toBeTruthy();
  });

  test("one shown note reads in the singular", async () => {
    await mount({
      choice: { view: "vault", changedOnly: false },
      vault: vault(vaultApi(raw(["Home.md"], { partial: true, omitted: 1 }))),
    });
    expect(screen.getByText("Showing 1 note; 1 more not listed.")).toBeTruthy();
  });

  test("a failed read shows its words and Retry reads again", async () => {
    const api = vaultApi("fail");
    await mount({ choice: { view: "vault", changedOnly: false }, vault: vault(api) });
    expect(screen.getByText("This list couldn't be read.")).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(api.entries).toHaveBeenCalledTimes(2);
  });

  test("Find narrows by name, Changed only by change, and each has its empty line", async () => {
    const api = vaultApi(raw(notes));
    const { rerender, props } = await mount({
      choice: { view: "vault", changedOnly: false },
      vault: vault(api),
    });
    const box = screen.getByRole("textbox", { name: "Find a file" });
    await user.type(box, "PLAN");
    expect(screen.getByRole("button", { name: "plan.md" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Home.md" })).toBeNull();
    await user.clear(box);
    await user.type(box, "zzz");
    expect(screen.getByText("No file matches.")).toBeTruthy();
    await user.clear(box);
    rerender(<Explorer {...props} choice={{ view: "vault", changedOnly: true }} />);
    expect(screen.getByRole("button", { name: "tasks.md" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "plan.md" })).toBeNull();
    rerender(
      <Explorer
        {...props}
        choice={{ view: "vault", changedOnly: true }}
        vault={vault(api, { letters: new Map(), marks: null })}
      />,
    );
    expect(screen.getByText("Nothing changed here.")).toBeTruthy();
  });

  const only = { view: "vault", changedOnly: true } as const;
  const NOTHING = /Nothing changed here|No note has changed/;

  test("Changed only never says nothing changed while the vault's changes are not known", async () => {
    const onVaultRead = vi.fn();
    const none = { letters: new Map(), marks: null };
    const lines = [
      ["unknown", "This list couldn't be read."],
      ["loading", "Loading…"],
      ["cut", "Showing the first 200 changes."],
      ["no_git", "This vault has no Git repository, so its changes aren't tracked."],
      [
        "outside",
        "This vault is part of a bigger Git repository. VIKI Agent doesn't list its changes.",
      ],
    ] as const;
    for (const [changes, line] of lines) {
      const view = await mount({
        choice: only,
        vault: vault(vaultApi(raw(notes)), { ...none, changes }),
        onVaultRead,
      });
      expect(screen.getByText(line)).toBeTruthy();
      expect(screen.queryByText(NOTHING)).toBeNull();
      const retry = screen.queryByRole("button", { name: "Retry" });
      expect(retry !== null).toBe(changes === "unknown");
      if (retry) {
        onVaultRead.mockClear();
        await user.click(retry);
        expect(onVaultRead).toHaveBeenCalledTimes(1);
      }
      view.unmount();
    }
  });

  test("Changed only lists a deleted note, with nothing to open, and no other deleted file", async () => {
    const letters = new Map([
      ["old/Gone.md", "D" as const],
      ["old/gone.png", "D" as const],
    ]);
    const { container } = await mount({
      choice: only,
      vault: vault(vaultApi(raw(notes)), { letters, marks: null }),
    });
    const gone = screen.getByText("Gone.md");
    expect(gone.closest("button")).toBeNull();
    expect(gone.closest("li")?.textContent).toContain("Deleted");
    expect(screen.queryByText("gone.png")).toBeNull();
    expect(container.textContent).not.toMatch(NOTHING);
  });

  test("a new folder's notes are untracked, and Changed only and Find list them", async () => {
    const letters = new Map([["reports/", "U" as const]]);
    const api = vaultApi(raw(["reports/a.md", "Home.md"]));
    await mount({ choice: only, vault: vault(api, { letters, marks: null }) });
    const row = { name: "a.md", description: "Untracked" };
    expect(screen.getByRole("button", row)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Home.md" })).toBeNull();
    await user.type(screen.getByRole("textbox", { name: "Find a file" }), "a.md");
    expect(screen.getByRole("button", row)).toBeTruthy();
  });

  test("a change that is no note leaves no false line", async () => {
    const letters = new Map([["images/a.png", "M" as const]]);
    await mount({
      choice: only,
      vault: vault(vaultApi(raw(notes)), { letters, marks: null }),
    });
    expect(screen.getByText("No note has changed.")).toBeTruthy();
  });

  test("Find over a big vault draws 200 matches and says how many more there are", async () => {
    const many = Array.from({ length: 203 }, (_, i) => `n${i}.md`);
    const { container } = await mount({
      choice: { view: "vault", changedOnly: false },
      vault: vault(vaultApi(raw(many)), { letters: new Map(), marks: null }),
    });
    await user.type(screen.getByRole("textbox", { name: "Find a file" }), "n");
    expect(container.querySelectorAll("button.explorer-row")).toHaveLength(200);
    expect(screen.getByText("3 more notes match. Type more of the name.")).toBeTruthy();
  });
});

describe("Bot", () => {
  const WORKSPACE = "11111111-1111-4111-8111-111111111111";
  const BOT = "22222222-2222-4222-8222-222222222222";
  function bot(kept: "vault" | "app" = "vault") {
    const folder = kept === "app" ? BOT : `bot-memory/${BOT}`;
    const vault = {
      entries: vi.fn(async () => ({
        entries: [`${folder}/lessons.md`, `${folder}/notes.md`].map((ref) => ({
          ref,
          modified: 1,
        })),
        partial: false,
        partial_reasons: [],
        omitted: 0,
      })),
    } as unknown as Pick<VaultApi, "entries" | "metadata">;
    const skills = {
      sources: vi.fn(async () => [{ source_id: "w", scope: "workspace" }]),
      catalog: vi.fn(
        async () =>
          ({
            source_id: "w",
            assets: [
              { name: "alpha", kind: "skill" },
              { name: "beta", kind: "skill" },
            ],
            partial: false,
            partial_reasons: [],
            omitted: 0,
          }) as unknown as NativeCatalog,
      ),
    } as unknown as NativeAssetsApi;
    return {
      name: "Chief",
      memory: { api: vault, workspaceId: WORKSPACE, botId: BOT, kept },
      skills,
      letters: new Map([[`${folder}/lessons.md`, "M" as const]]),
      changes: "listed" as const,
      marks: null,
      worktrees: [
        {
          workspaceId: "w1",
          worktreeId: "wt9",
          name: "handoff-fix",
          note: "In review",
          here: false,
        },
      ],
    };
  }

  test("Changed only lists a deleted memory note, and no other Bot's", async () => {
    const data = bot();
    const other = "33333333-3333-4333-8333-333333333333";
    data.letters = new Map([
      [`bot-memory/${BOT}/old.md`, "D"],
      [`bot-memory/${other}/theirs.md`, "D"],
    ] as never);
    await mount({ choice: { view: "bot", changedOnly: true }, bot: data });
    const gone = screen.getByText("old");
    expect(gone.closest("button")).toBeNull();
    expect(gone.closest("li")?.textContent).toContain("Deleted");
    expect(screen.queryByText("theirs")).toBeNull();
    expect(screen.queryByText("Nothing changed here.")).toBeNull();
  });

  test("Memory, Skills (n) and Worktrees; each opens as the spec says", async () => {
    const onOpenSkills = vi.fn();
    const onOpenWorktree = vi.fn();
    const { props } = await mount({
      choice: { view: "bot", changedOnly: false },
      bot: bot(),
      onOpenSkills,
      onOpenWorktree,
    });
    expect(screen.getByText("Chief · memory, skills, worktrees")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Memory" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Skills", description: "2" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Worktrees" })).toBeTruthy();
    await user.click(screen.getByRole("button", { name: "lessons" }));
    expect(props.onOpen).toHaveBeenCalledWith(
      { workspaceId: WORKSPACE, ref: `bot-memory/${BOT}/lessons.md`, diff: true },
      "preview",
    );
    await user.click(screen.getByRole("button", { name: "Skills" }));
    await user.click(screen.getByRole("button", { name: "alpha" }));
    expect(onOpenSkills).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "handoff-fix" }));
    expect(onOpenWorktree).toHaveBeenCalledWith("w1", "wt9");
  });

  test("a filter keeps the line of a list that could not be read, with its Retry", async () => {
    const data = bot();
    vi.mocked(data.memory.api.entries).mockRejectedValue(new Error("down"));
    vi.mocked(data.skills.sources).mockRejectedValue(new Error("down"));
    await mount({ choice: { view: "bot", changedOnly: true }, bot: data });
    expect(screen.queryByText("Nothing changed here.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(data.memory.api.entries).toHaveBeenCalledTimes(2);
    cleanup();
    await mount({ choice: { view: "bot", changedOnly: false }, bot: { ...data, worktrees: [] } });
    await user.type(screen.getByRole("textbox", { name: "Find a file" }), "zzz");
    expect(screen.queryByText("No file matches.")).toBeNull();
    expect(screen.getAllByText("This list couldn't be read.")).toHaveLength(2);
  });

  test("Changed only says when the changes of a Bot's memory are not known", async () => {
    const onVaultRead = vi.fn();
    await mount({
      choice: { view: "bot", changedOnly: true },
      bot: { ...bot(), letters: new Map(), changes: "unknown" },
      onVaultRead,
    });
    expect(screen.queryByText("Nothing changed here.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(onVaultRead).toHaveBeenCalledTimes(1);
  });

  test("changing Bots without a new cue starts a fresh memory read", async () => {
    const data = bot();
    const { props, rerender } = await mount({
      choice: { view: "bot", changedOnly: false },
      bot: data,
    });
    expect(data.memory.api.entries).toHaveBeenCalledTimes(1);
    const next = {
      ...data,
      memory: { ...data.memory, botId: "33333333-3333-4333-8333-333333333333" },
    };
    rerender(<Explorer {...props} bot={next} />);
    await flush();
    expect(data.memory.api.entries).toHaveBeenCalledTimes(2);
  });

  test("a reply cue re-reads memory but not the skills", async () => {
    const data = bot();
    const props = build({ choice: { view: "bot", changedOnly: false }, bot: data });
    const { rerender } = render(<Explorer {...props} />);
    await flush();
    const entries = vi.mocked(data.memory.api.entries);
    const sources = vi.mocked(data.skills.sources);
    const catalog = vi.mocked(data.skills.catalog);
    expect([entries.mock.calls.length, sources.mock.calls.length]).toEqual([1, 1]);
    rerender(<Explorer {...props} cue="c1" />);
    await flush();
    expect(entries).toHaveBeenCalledTimes(2);
    expect(sources).toHaveBeenCalledTimes(1);
    expect(catalog).toHaveBeenCalledTimes(1);
  });

  test("a note kept in the app opens through the outside editor", async () => {
    const onOpenMemory = vi.fn();
    const { props } = await mount({
      choice: { view: "bot", changedOnly: false },
      bot: bot("app"),
      onOpenMemory,
    });
    await user.click(screen.getByRole("button", { name: "notes" }));
    expect(onOpenMemory).toHaveBeenCalledWith(`${BOT}/notes.md`);
    expect(props.onOpen).not.toHaveBeenCalled();
  });

  test("without a vault to read, the memory line says so", async () => {
    await mount({
      choice: { view: "bot", changedOnly: false },
      bot: { ...bot(), memory: null },
    });
    expect(screen.getByText("Memory can't be read in this window.")).toBeTruthy();
  });
});

describe("states", () => {
  test("a loading root says Loading", async () => {
    const api = {
      tree: vi.fn(() => new Promise(() => undefined)),
      changes: vi.fn(() => new Promise(() => undefined)),
      search: vi.fn(),
    } as unknown as CodeApi;
    await mount({ codeApi: api });
    expect(screen.getByText("Loading…")).toBeTruthy();
  });

  test("a failed read shows its words and Retry reads the folder again", async () => {
    const code = fakeCode({ "": "fail" });
    await mount({ codeApi: code.api });
    expect(screen.getByRole("alert").textContent).toContain("This list couldn't be read.");
    const before = code.tree.mock.calls.length;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await flush();
    expect(code.tree.mock.calls.length).toBe(before + 1);
  });

  test("an empty folder, a folder that is gone and a cut listing each have their line", async () => {
    const empty = await mount({ codeApi: fakeCode({ "": [] }).api });
    expect(screen.getByText("This folder is empty.")).toBeTruthy();
    empty.unmount();
    const gone = await mount({
      codeApi: {
        tree: vi.fn(async () => {
          throw new CodeApiError("root_unavailable");
        }),
        changes: vi.fn(async () => changed()),
        search: vi.fn(),
      } as unknown as CodeApi,
    });
    expect(screen.getByText("The folder is not where it was registered.")).toBeTruthy();
    gone.unmount();
    await mount({ codeApi: fakeCode({ "": { truncated: [file("a.ts")] } }).api });
    expect(screen.getByText("Showing the first 2,000 entries.")).toBeTruthy();
  });

  test("Changed only with nothing changed says so", async () => {
    await mount({ choice: { view: "chat", changedOnly: true } });
    expect(screen.getByText("Nothing changed here.")).toBeTruthy();
  });

  test("Changed only lists changed files and their folders, open", async () => {
    const code = fakeCode(
      { "": [dir("src"), file("a.ts")], src: [file("b.ts"), file("c.ts")] },
      changed(change("src/b.ts")),
    );
    await mount({ codeApi: code.api, choice: { view: "chat", changedOnly: true } });
    await act(async () => {
      for (let i = 0; i < 20; i++) await Promise.resolve();
    });
    expect(screen.queryByRole("button", { name: "a.ts" })).toBeNull();
    expect(screen.getByRole("button", { name: "b.ts" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "c.ts" })).toBeNull();
  });

  describe("a new folder, which Git names without its files", () => {
    const untracked = changed({
      ...change("reports/"),
      index: "?",
      worktree: "?",
      kind: "untracked",
    });
    const folders = () => ({
      "": [dir("reports"), dir("src")],
      reports: [dir("deep"), file("a.md")],
      "reports/deep": [file("b.md")],
      src: [file("kept.ts")],
    });
    const a = { name: "a.md", description: "Untracked" };

    test("Changed only shows it as a row that opens, then its files and the folders in it", async () => {
      const code = fakeCode(folders(), untracked);
      await mount({ codeApi: code.api, choice: { view: "chat", changedOnly: true } });
      expect(screen.queryByText("Nothing changed here.")).toBeNull();
      const reports = screen.getByRole("button", { name: "reports", description: "Untracked" });
      expect(reports.getAttribute("aria-expanded")).toBe("false");
      expect(screen.queryByText("src")).toBeNull();
      await user.click(reports);
      expect(screen.getByRole("button", a)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "reports" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "deep" }));
      expect(screen.getByRole("button", { name: "b.md", description: "Untracked" })).toBeTruthy();
    });

    test("the tree gives the folder and its files the letter", async () => {
      await mount({ codeApi: fakeCode(folders(), untracked).api });
      await user.click(screen.getByRole("button", { name: "reports", description: "Untracked" }));
      await user.click(screen.getByRole("button", { name: "src" }));
      expect(screen.getByRole("button", a)).toBeTruthy();
      expect(
        screen.getByRole("button", { name: "kept.ts" }).getAttribute("aria-describedby"),
      ).toBeNull();
    });

    test("a file this chat changed in it shows while the folder is still closed", async () => {
      await mount({
        codeApi: fakeCode(folders(), untracked).api,
        choice: { view: "chat", changedOnly: true },
        chat: { ...chatData, marks: chatMarks(["reports/a.md"], []) },
      });
      expect(screen.getByRole("button", { name: "reports" })).toBeTruthy();
      expect(
        screen.getByRole("button", {
          name: "a.md",
          description: "Changed in this chat, Untracked",
        }),
      ).toBeTruthy();
    });

    test("Find lists its files once it is open, and says so before", async () => {
      vi.useFakeTimers();
      render(<Explorer {...build({ codeApi: fakeCode(folders(), untracked).api })} />);
      await flush();
      const box = screen.getByRole("textbox", { name: "Find a file" });
      const find = async (value: string) => {
        fireEvent.change(box, { target: { value } });
        await act(async () => {
          vi.advanceTimersByTime(250);
        });
        await flush();
      };
      const hint = "Files in a new folder are found once you open the folder.";
      await find("a.md");
      expect(screen.getByText(hint)).toBeTruthy();
      await find("");
      await user.click(screen.getByRole("button", { name: "reports" }));
      await user.click(screen.getByRole("button", { name: "deep" }));
      await find("a.md");
      expect(screen.getByRole("button", a)).toBeTruthy();
      expect(screen.queryByText(hint)).toBeNull();
    });

    test("one that holds only links says so", async () => {
      const code = fakeCode(
        { "": [dir("reports")], reports: [{ name: "l", type: "link", size: null }] },
        untracked,
      );
      await mount({ codeApi: code.api, choice: { view: "chat", changedOnly: true } });
      await user.click(screen.getByRole("button", { name: "reports" }));
      expect(
        screen.getByText("This folder holds only links, which aren't shown here."),
      ).toBeTruthy();
      expect(screen.queryByText("This folder is empty.")).toBeNull();
    });
  });

  test("a failed Find says why, and offers Retry only where it can help", async () => {
    vi.useFakeTimers();
    const code = fakeCode({ "": [file("a.ts")] }, changed(), ["src/found.ts"]);
    render(<Explorer {...build({ codeApi: code.api })} />);
    await flush();
    const wait = async () => {
      await act(async () => {
        vi.advanceTimersByTime(250);
      });
      await flush();
    };
    const box = screen.getByRole("textbox", { name: "Find a file" }) as HTMLInputElement;
    expect(box.maxLength).toBe(200);
    const cases = [
      ["invalid_query", "That's too long to search for. Type less of the name."],
      ["too_large", "This project has too many files to search by name."],
      ["not_repository", "Find needs a Git repository: it searches the files Git tracks."],
      ["unavailable", "The search didn't answer."],
    ] as const;
    for (const [reason, line] of cases) {
      code.search.mockRejectedValueOnce(new CodeApiError(reason));
      fireEvent.change(box, { target: { value: `found ${reason}` } });
      await wait();
      expect(screen.getByText(line)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Retry" }) !== null).toBe(
        reason === "unavailable",
      );
    }
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await wait();
    expect(screen.getByRole("button", { name: "found.ts" })).toBeTruthy();
  });

  test("Changed only never says nothing changed while the changes are unread, unreadable or cut", async () => {
    const only = { view: "chat", changedOnly: true } as const;
    const failing = fakeCode({ "": [file("a.ts")] });
    failing.changes.mockRejectedValue(new CodeApiError("unavailable"));
    const failed = await mount({ codeApi: failing.api, choice: only });
    expect(screen.queryByText("Nothing changed here.")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Retry" }));
    expect(failing.changes).toHaveBeenCalledTimes(2);
    failed.unmount();

    const slow = fakeCode({ "": [file("a.ts")] });
    slow.changes.mockReturnValue(new Promise(() => {}));
    const loading = await mount({ codeApi: slow.api, choice: only });
    expect(screen.queryByText("Nothing changed here.")).toBeNull();
    expect(screen.getByText("Loading…")).toBeTruthy();
    loading.unmount();

    const cut = fakeCode({ "": [file("a.ts")] }, { ...changed(change("a.ts")), truncated: true });
    await mount({ codeApi: cut.api, choice: only });
    expect(screen.getByRole("button", { name: "a.ts" })).toBeTruthy();
    expect(screen.getByText("Showing the first 2,000 changes.")).toBeTruthy();
  });

  test("Changed only lists what this chat changed in a folder that was never opened", async () => {
    await mount({
      choice: { view: "chat", changedOnly: true },
      chat: { ...chatData, marks: chatMarks(["src/B.ts"], []) },
    });
    expect(screen.getByRole("button", { name: "B.ts" })).toBeTruthy();
  });

  test("Find adds new files the search route cannot know, and says when more files match", async () => {
    vi.useFakeTimers();
    const code = fakeCode(
      { "": [file("a.ts")] },
      changed({ ...change("new-report.md"), index: "?", worktree: "?", kind: "untracked" }),
      ["docs/report.md"],
    );
    code.search.mockResolvedValue({ hits: ["docs/report.md"], truncated: true });
    render(<Explorer {...build({ codeApi: code.api })} />);
    await flush();
    fireEvent.change(screen.getByRole("textbox", { name: "Find a file" }), {
      target: { value: "report" },
    });
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    await flush();
    expect(screen.getByRole("button", { name: "new-report.md" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "report.md" })).toBeTruthy();
    expect(screen.getByText("More files match. Type more of the name.")).toBeTruthy();
  });

  test("Find over a trusted code folder asks the search route 250 ms after typing stops", async () => {
    vi.useFakeTimers();
    const code = fakeCode({ "": [file("a.ts")] }, changed(), ["src/found.ts"]);
    render(<Explorer {...build({ codeApi: code.api })} />);
    await flush();
    fireEvent.change(screen.getByRole("textbox", { name: "Find a file" }), {
      target: { value: "found" },
    });
    expect(code.search).not.toHaveBeenCalled();
    await act(async () => {
      vi.advanceTimersByTime(250);
    });
    await flush();
    expect(code.search).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "found.ts" })).toBeTruthy();
  });

  test("Find typed and then hidden runs no search when its timer fires", async () => {
    vi.useFakeTimers();
    const code = fakeCode({ "": [file("a.ts")] }, changed(), ["src/found.ts"]);
    const props = build({ codeApi: code.api });
    const { rerender } = render(<Explorer {...props} />);
    await flush();
    fireEvent.change(screen.getByRole("textbox", { name: "Find a file" }), {
      target: { value: "found" },
    });
    rerender(<Explorer {...props} shown={false} />);
    await act(async () => {
      vi.advanceTimersByTime(1000);
    });
    await flush();
    expect(code.search).not.toHaveBeenCalled();
  });

  test("Find over an untrusted folder says to trust it and does not search", async () => {
    const code = fakeCode({ "": [file("a.ts")] });
    await mount({ codeApi: code.api, chat: { ...chatData, trusted: false } });
    await user.type(screen.getByRole("textbox", { name: "Find a file" }), "a");
    expect(screen.getByText("Trust this folder to search its tracked files.")).toBeTruthy();
    expect(code.search).not.toHaveBeenCalled();
  });
});

describe("code views keep their own extras", () => {
  test("Unsaved changes lists the dirty files and opens one kept; Open in Projects asks App", async () => {
    putBuffer({
      workspaceId: "w1",
      ref: "src/edit.ts",
      base: { text: "a", sha256: "x", encoding: "utf-8", newline: "lf" },
      text: "b",
    } as unknown as Parameters<typeof putBuffer>[0]);
    try {
      const onOpenProject = vi.fn();
      const { props } = await mount({ onOpenProject });
      expect(screen.getByText("Unsaved changes")).toBeTruthy();
      await user.click(screen.getByRole("button", { name: "src/edit.ts" }));
      expect(props.onOpen).toHaveBeenCalledWith(
        { workspaceId: "w1", ref: "src/edit.ts", diff: false },
        "keep",
      );
      await user.click(screen.getByRole("button", { name: "Open in Projects" }));
      expect(onOpenProject).toHaveBeenCalledWith("w1");
    } finally {
      dropBuffer("w1", "src/edit.ts");
    }
  });

  test("Open in Projects is drawn only when App hands the opener over", async () => {
    const { onOpenProject: _omitted, ...props } = build();
    render(<Explorer {...props} />);
    await flush();
    expect(screen.getByRole("button", { name: "a.ts" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open in Projects" })).toBeNull();
  });

  test("the unsaved list is a group named by its heading", async () => {
    putBuffer({
      workspaceId: "w1",
      ref: "src/edit.ts",
      base: { text: "a", sha256: "x", encoding: "utf-8", newline: "lf" },
      text: "b",
    } as unknown as Parameters<typeof putBuffer>[0]);
    try {
      await mount();
      const group = screen.getByRole("group", { name: "Unsaved changes" });
      expect(within(group).getByRole("button", { name: "src/edit.ts" })).toBeTruthy();
    } finally {
      dropBuffer("w1", "src/edit.ts");
    }
  });
});

describe("per-token cost", () => {
  test("a parent re-render with equal inputs runs no flattenRows", async () => {
    const props = build();
    const { rerender } = render(<Explorer {...props} />);
    await flush();
    const spy = vi.mocked(tree.flattenRows);
    const before = spy.mock.calls.length;
    expect(before).toBeGreaterThan(0);
    for (let i = 0; i < 3; i++)
      rerender(
        <Explorer
          {...props}
          onOpen={vi.fn()}
          onOpenWorktree={vi.fn()}
          onOpenProject={vi.fn()}
          onOpenSkills={vi.fn()}
          onOpenMemory={vi.fn()}
          onVaultRead={vi.fn()}
        />,
      );
    expect(spy.mock.calls.length).toBe(before);
  });

  test("a keystroke in a dirty editor runs no flattenRows, shown or hidden", async () => {
    const props = build();
    const { rerender } = render(<Explorer {...props} />);
    await flush();
    rerender(<Explorer {...props} shown={false} />);
    await flush();
    const spy = vi.mocked(tree.flattenRows);
    const before = spy.mock.calls.length;
    try {
      for (let i = 0; i < 5; i++) {
        act(() =>
          putBuffer({
            workspaceId: "w1",
            ref: "x.ts",
            base: { text: "a", sha256: "x", encoding: "utf-8", newline: "lf" },
            text: `b${i}`,
          } as unknown as Parameters<typeof putBuffer>[0]),
        );
      }
      await flush();
      expect(spy.mock.calls.length).toBe(before);
    } finally {
      dropBuffer("w1", "x.ts");
    }
  });
});

test("a chat that changes folders without a new cue reads the new folder", async () => {
  const { api, tree } = fakeCode({ "": [] });
  tree.mockImplementation(async (id: string, path: string) => ({
    path,
    entries: [file(`${id}.ts`)],
    truncated: false,
  }));
  const { props, rerender } = await mount({ codeApi: api });
  expect(screen.getByText("w1.ts")).toBeTruthy();
  rerender(<Explorer {...props} chat={{ ...chatData, workspaceId: "w2" }} />);
  await flush();
  expect(screen.queryByText("w1.ts")).toBeNull();
  expect(screen.getByText("w2.ts")).toBeTruthy();
});

test.each([false, true])(
  "a new chat folder reads only once when visible (hidden during switch: %s)",
  async (hidden) => {
    const { api, tree } = fakeCode({ "": [file("notes.md")] });
    const { props, rerender } = await mount({ codeApi: api });
    const next = { ...props, chat: { ...chatData, workspaceId: "w2" }, cue: "new reply" };
    if (hidden) {
      rerender(<Explorer {...props} shown={false} />);
      await flush();
      rerender(<Explorer {...next} shown={false} />);
      await flush();
      expect(tree).toHaveBeenCalledTimes(1);
    }
    rerender(<Explorer {...next} />);
    await flush();
    expect(tree.mock.calls.map(([id]) => id)).toEqual(["w1", "w2"]);
  },
);
