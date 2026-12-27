import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { type ReactElement, useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { PullProjectRowJson, PullsApi } from "../../clients/code/pullsApi";
import {
  type DecisionJson,
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import type { SyncApi } from "../../clients/code/syncApi";
import { type ChatActivity, createProjectsStore } from "../../state/projects";
import { resetRoots } from "../../state/sessionRoots";
import { readCss } from "../../testing/css";
import {
  type ProjectsPageTools,
  type ProjectsSelection,
  ProjectsView,
  type ProjectsViewProps,
} from "./ProjectsView";

const APP = "00000000-0000-4000-8000-0000000000a1";
const SITE = "00000000-0000-4000-8000-0000000000a2";
const VAULT = "00000000-0000-4000-8000-0000000000b1";

function folder(over: Partial<WorkspaceJson> & { workspace_id: string }): WorkspaceJson {
  return {
    kind: "code",
    root: "C:/code/app",
    root_available: true,
    name: "app",
    policy: "ordinary",
    policy_revision: 3,
    root_physical_id: "phys-1",
    identity: { established: false, git_root_oids: 0, inherits_from: null, probed_at: "" },
    ...over,
  } as WorkspaceJson;
}

let seq = 0;
function tree(over: Partial<WorktreeJson> & { branch: string; name: string }): WorktreeJson {
  seq += 1;
  return {
    worktree_id: `10000000-0000-4000-8000-${String(seq).padStart(12, "0")}`,
    workspace_id: APP,
    base_oid: "a".repeat(40),
    path: `C:/home/me/work/app/${over.name}`,
    state: "ready",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    origin: "ui",
    ...over,
  };
}

const root = (session: string, workspace: string, worktree: string | null) =>
  ({ session_id: session, workspace_id: workspace, worktree_id: worktree }) as SessionRootJson;

const decision = (wt: WorktreeJson, reason: DecisionJson["reason"]): DecisionJson => ({
  worktree_id: wt.worktree_id,
  action: reason === "merged" ? "remove" : "keep",
  reason,
  idle_since: null,
  eligible_at: null,
  bytes: null,
});

interface Setup {
  folders?: WorkspaceJson[];
  worktrees?: WorktreeJson[];
  roots?: SessionRootJson[];
  activity?: Record<string, ChatActivity>;
  decisions?: DecisionJson[] | "fail";
  rootsRead?: () => Promise<{ roots: SessionRootJson[]; truncated: boolean }>;
  create?: RootsApi["create"];
  startTask?: RootsApi["startTask"];
  selection?: ProjectsSelection | null;
  renderWorktree?: ProjectsViewProps["renderWorktree"];
  /** The project's pull request rows; without it the store has no pulls api. */
  pulls?: PullProjectRowJson[];
  /** Also in's start; without it the view offers no Also in. */
  startSession?: ProjectsViewProps["startSession"];
}

function setup(opts: Setup = {}) {
  const worktrees = opts.worktrees ?? [];
  const api = {
    roots: vi.fn(opts.rootsRead ?? (async () => ({ roots: opts.roots ?? [], truncated: false }))),
    worktrees: vi.fn(async () => ({ worktrees, truncated: false })),
    cleanup: vi.fn(async (_project: string) => {
      if (opts.decisions === "fail") throw new RootsApiError("unavailable");
      return opts.decisions ?? [];
    }),
    create: vi.fn(opts.create ?? (async () => worktrees[0] as WorktreeJson)),
    startTask: vi.fn(
      opts.startTask ?? (async () => Promise.reject(new RootsApiError("unavailable"))),
    ),
  };
  const pullsApi = opts.pulls
    ? {
        project: vi.fn(async (id: string) => ({
          workspace_id: id,
          worktrees: opts.pulls as PullProjectRowJson[],
        })),
      }
    : null;
  // With pull requests the rows also have git facts: pushed, one commit ahead of the base.
  const syncApi = opts.pulls
    ? {
        health: vi.fn(async (id: string) => ({
          workspace_id: id,
          base: { name: "main", oid: "b".repeat(40), remote: null },
          main: { branch: "main", changes: 0, truncated: false },
          worktrees: worktrees.map((wt) => ({
            worktree_id: wt.worktree_id,
            branch: wt.branch,
            head_oid: "c".repeat(40),
            changes: 0,
            truncated: false,
            conflicts: 0,
            operation: null,
            base_ahead: 1,
            base_behind: 0,
            remote: { name: "origin", state: "ready", ahead: 0, behind: 0 },
          })),
        })),
      }
    : null;
  const store = createProjectsStore(api as unknown as RootsApi, {
    timers: { set: () => 1, clear: () => {} },
    ...(pullsApi ? { pulls: pullsApi as unknown as PullsApi } : {}),
    ...(syncApi ? { sync: syncApi as unknown as SyncApi } : {}),
  });
  const spies = {
    onSelect: vi.fn(),
    onAction: vi.fn(),
    onAddProject: vi.fn(),
    onCreated: vi.fn(),
    onUnopened: vi.fn(),
    formOpen: { current: false },
  };
  const renderPage = (label: string) => (id: string, t: ProjectsPageTools) => {
    return (
      <div>
        <p>{`${label} page ${id}`}</p>
        <button
          type="button"
          onClick={() => t.openNewWorktree({ name: "issue-12", firstMessage: "Fix #12" })}
        >
          page new
        </button>
        <button type="button" onClick={() => t.select({ kind: "project", workspaceId: SITE })}>
          page to site
        </button>
        <button type="button" onClick={() => t.prChanged?.(APP)}>
          page pr changed
        </button>
        <button type="button" onClick={() => t.retry(store.getSnapshot().pending[0]?.id ?? "")}>
          page retry
        </button>
      </div>
    );
  };
  function Harness(extra: Partial<ProjectsViewProps>): ReactElement {
    const [selection, setSelection] = useState<ProjectsSelection | null>(opts.selection ?? null);
    const props: ProjectsViewProps = {
      store,
      folders: opts.folders ?? [folder({ workspace_id: APP, name: "app" })],
      activity: new Map(Object.entries(opts.activity ?? {})),
      selection,
      onSelect: (next) => {
        spies.onSelect(next);
        setSelection(next);
      },
      renderProject: renderPage("project"),
      renderWorktree: opts.renderWorktree ?? renderPage("worktree"),
      renderStorage: (t) => (
        <button type="button" onClick={() => t.storageChanged?.()}>
          storage page
        </button>
      ),
      onAction: spies.onAction,
      onAddProject: spies.onAddProject,
      onCreated: spies.onCreated,
      onUnopened: spies.onUnopened,
      formOpen: spies.formOpen,
      ...(opts.startSession ? { startSession: opts.startSession } : {}),
      ...extra,
    };
    return <ProjectsView {...props} />;
  }
  const view = render(<Harness />);
  return { api, store, view, pullsApi, ...spies };
}

const rowOf = (name: string) =>
  screen.getByText(name, { selector: ".projects-row-name" }).closest("li") as HTMLElement;
const stages = () =>
  [...document.querySelectorAll<HTMLElement>(".projects-row")].map((row) => row.dataset.stage);

function narrow() {
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: !query.startsWith("(min-width:"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
}

beforeEach(() => resetRoots());
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  resetRoots();
});

describe("the tree", () => {
  function busy() {
    const fix = tree({ branch: "viki/fix-login", name: "fix-login" });
    const dark = tree({ branch: "viki/dark-mode", name: "dark-mode" });
    const bot = tree({ branch: "viki/bot-memory", name: "bot-memory" });
    const idle = tree({ branch: "viki/spike", name: "spike" });
    return {
      worktrees: [idle, bot, dark, fix],
      roots: [root("s-wait", APP, fix.worktree_id), root("s-run", APP, bot.worktree_id)],
      activity: { "s-wait": "needs", "s-run": "working" } as Record<string, ChatActivity>,
      decisions: [decision(dark, "merged")],
    };
  }

  test("the first line counts what needs you and names the one next action", async () => {
    const { onAction } = setup(busy());
    await screen.findByText("1 needs you · 1 merged · 1 working");
    fireEvent.click(screen.getByRole("button", { name: "Next: Answer in chat, fix-login" }));
    expect(onAction).toHaveBeenCalledWith(
      { kind: "answer_in_chat" },
      { workspaceId: APP, row: expect.objectContaining({ name: "fix-login" }) },
    );
  });

  test("a pull request that can merge shows in the first line and on its row", async () => {
    const wt = tree({ branch: "viki/dark-mode", name: "dark-mode" });
    const { onAction } = setup({
      worktrees: [wt],
      pulls: [
        {
          worktree_id: wt.worktree_id,
          pull: {
            number: 41,
            title: "Dark mode",
            url: "https://github.com/o/r/pull/41",
            state: "OPEN",
            is_draft: false,
            review_decision: "APPROVED",
            head_ref_name: "viki/dark-mode",
            head_ref_oid: "c".repeat(40),
            updated_at: null,
            checks: [],
            mergeable: "MERGEABLE",
            merge_state: "CLEAN",
            base_ref_name: "main",
          },
          others: [],
          head_matches: true,
        },
      ],
    });
    await screen.findByText("1 ready to merge");
    const row = rowOf("dark-mode");
    // No check on GitHub allows Merge, but nothing says that checks passed.
    expect(within(row).getByText("PR #41").querySelector(".ico")).toBeNull();
    expect(within(row).getByText("The pull request is ready to merge.")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Merge #41" }));
    expect(onAction).toHaveBeenCalledWith(expect.objectContaining({ kind: "merge", number: 41 }), {
      workspaceId: APP,
      row: expect.objectContaining({ name: "dark-mode" }),
    });
  });

  test("a page's prChanged reads the project's pull requests again", async () => {
    const wt = tree({ branch: "viki/dark-mode", name: "dark-mode" });
    const { pullsApi } = setup({
      worktrees: [wt],
      pulls: [],
      selection: { kind: "worktree", workspaceId: APP, worktreeId: wt.worktree_id },
    });
    await screen.findByText("page new");
    await waitFor(() => expect(pullsApi?.project).toHaveBeenCalledTimes(1));
    fireEvent.click(screen.getByRole("button", { name: "page pr changed" }));
    await waitFor(() => expect(pullsApi?.project).toHaveBeenCalledTimes(2));
  });

  test("with nothing to do the first line is quiet and has no next action", async () => {
    setup({ worktrees: [tree({ branch: "viki/spike", name: "spike" })] });
    await screen.findByText("Nothing needs you.");
    expect(screen.queryByRole("button", { name: /^Next:/ })).toBeNull();
  });

  test("rows sort needs you, merged, working, idle", async () => {
    setup(busy());
    await screen.findByText("fix-login");
    expect(stages()).toEqual(["needs_you", "merged", "working", "idle"]);
  });

  test("each row shows its stage word and its own main button", async () => {
    const { onAction } = setup(busy());
    await screen.findByText("fix-login");
    const expected: [string, string, string][] = [
      ["fix-login", "Needs you", "Answer in chat"],
      ["dark-mode", "Merged", "Clean up"],
      ["bot-memory", "Working", "Open chat"],
      ["spike", "Idle", "Start chat"],
    ];
    for (const [name, word, button] of expected) {
      const row = rowOf(name);
      expect(within(row).getByText(word)).toBeTruthy();
      expect(within(row).getByRole("button", { name: button })).toBeTruthy();
    }
    fireEvent.click(within(rowOf("dark-mode")).getByRole("button", { name: "Clean up" }));
    expect(onAction).toHaveBeenCalledWith(
      { kind: "clean_up" },
      { workspaceId: APP, row: expect.objectContaining({ name: "dark-mode" }) },
    );
  });

  test("a row's purpose shows beside its name, and its why line beneath", async () => {
    setup({
      worktrees: [tree({ branch: "viki/spike", name: "spike", purpose: "Try SQLite" })],
    });
    const row = await screen.findByText("spike").then(() => rowOf("spike"));
    expect(within(row).getByText("Try SQLite")).toBeTruthy();
    // The stage word says it all, so an idle row has no line of why.
    expect(row.querySelector(".projects-row-why")).toBeNull();
  });

  test("empty: no project folders at all", async () => {
    const { onAddProject } = setup({ folders: [folder({ workspace_id: VAULT, kind: "vault" })] });
    await screen.findByText(
      "No projects yet. Add a code repository to give chats a place to work.",
    );
    const add = screen.getAllByRole("button", { name: "Add project…" });
    fireEvent.click(add[add.length - 1] as HTMLElement);
    expect(onAddProject).toHaveBeenCalled();
    expect(screen.queryByText("Nothing needs you.")).toBeNull();
  });

  test("loading: no rows and no 'No worktrees yet' before the first read answers", async () => {
    setup({ rootsRead: () => new Promise(() => {}) });
    expect(await screen.findByText("Loading projects…")).toBeTruthy();
    expect(screen.queryByText("No worktrees yet.")).toBeNull();
  });

  test("read failed: rows already on screen stay, with the notice and Refresh", async () => {
    const wt = tree({ branch: "viki/spike", name: "spike" });
    let fail = false;
    const { api, store } = setup({
      worktrees: [wt],
      rootsRead: async () => {
        if (fail) throw new RootsApiError("unavailable");
        return { roots: [], truncated: false };
      },
    });
    await screen.findByText("spike");
    fail = true;
    act(() => store.refresh([APP]));
    await screen.findByText("Projects could not be read.");
    expect(screen.getByText("spike")).toBeTruthy();
    const calls = api.roots.mock.calls.length;
    fail = false;
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await waitFor(() => expect(api.roots.mock.calls.length).toBeGreaterThan(calls));
    await waitFor(() => expect(screen.queryByText("Projects could not be read.")).toBeNull());
  });

  test("folder gone: a chip and Remove from list, no other button", async () => {
    const { onAction } = setup({
      folders: [folder({ workspace_id: APP, name: "old", root_available: false })],
    });
    await screen.findByText("Folder not found");
    fireEvent.click(screen.getByRole("button", { name: "Remove from list" }));
    expect(onAction).toHaveBeenCalledWith(
      { kind: "remove_from_list" },
      { workspaceId: APP, row: null },
    );
    expect(screen.queryByText("No worktrees yet.")).toBeNull();
  });

  test("not trusted: a chip and Trust this project", async () => {
    const { onAction } = setup({
      folders: [folder({ workspace_id: APP, name: "aki", policy: "existing_readonly" })],
    });
    await screen.findByText("Not trusted");
    fireEvent.click(screen.getByRole("button", { name: "Trust this project" }));
    expect(onAction).toHaveBeenCalledWith({ kind: "trust" }, { workspaceId: APP, row: null });
  });

  test("a row's action closes the Storage page, which hid the page it opens", async () => {
    setup({
      folders: [folder({ workspace_id: APP, name: "aki", policy: "existing_readonly" })],
    });
    await screen.findByText("Not trusted");
    fireEvent.click(screen.getByRole("button", { name: "Storage" }));
    expect(screen.getByText("storage page")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Trust this project" }));
    expect(screen.queryByText("storage page")).toBeNull();
  });

  test("protected by a match: a Protected chip and Remove from list, no Trust", async () => {
    const identity = {
      established: false,
      git_root_oids: 0,
      inherits_from: SITE,
      probed_at: "",
    };
    const { onAction } = setup({
      folders: [folder({ workspace_id: APP, name: "aki", policy: "protected", identity })],
    });
    await screen.findByText("Protected");
    expect(screen.queryByText("Not trusted")).toBeNull();
    expect(screen.queryByRole("button", { name: "Trust this project" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Remove from list" }));
    expect(onAction).toHaveBeenCalledWith(
      { kind: "remove_from_list" },
      { workspaceId: APP, row: null },
    );
  });

  test("protected by its user: a Protected chip and no button", async () => {
    setup({ folders: [folder({ workspace_id: APP, name: "aki", policy: "protected" })] });
    await screen.findByText("Protected");
    expect(screen.queryByRole("button", { name: "Trust this project" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Remove from list" })).toBeNull();
  });

  test("not trusted with worktrees: one Trust this project, on the project line, and rows keep their stage", async () => {
    setup({
      folders: [folder({ workspace_id: APP, name: "aki", policy: "existing_readonly" })],
      worktrees: [tree({ branch: "viki/spike", name: "spike" })],
    });
    const row = await screen.findByText("spike").then(() => rowOf("spike"));
    expect(screen.getAllByRole("button", { name: "Trust this project" })).toHaveLength(1);
    expect(within(row).queryByRole("button", { name: "Trust this project" })).toBeNull();
    expect(within(row).getByText("Idle")).toBeTruthy();
    expect(within(row).getByText("Trust this project to work in it.")).toBeTruthy();
  });

  test("no worktrees: the line and a New worktree button that opens the dialog for that project", async () => {
    setup({
      folders: [
        folder({ workspace_id: APP, name: "app" }),
        folder({ workspace_id: SITE, name: "site" }),
      ],
    });
    await screen.findAllByText("No worktrees yet.");
    const group = screen
      .getAllByText("site", { selector: ".projects-group-name" })[0]
      ?.closest("li") as HTMLElement;
    fireEvent.click(within(group).getByRole("button", { name: "New worktree" }));
    const dialog = screen.getByRole("dialog", { name: "New worktree" });
    expect((within(dialog).getByLabelText("Project") as HTMLSelectElement).value).toBe(SITE);
  });

  test("a plan that could not be read says so, and rows keep their stage", async () => {
    setup({ worktrees: [tree({ branch: "viki/spike", name: "spike" })], decisions: "fail" });
    await screen.findByText("Merged work could not be checked.");
    expect(stages()).toEqual(["idle"]);
  });

  test("the plan is read for trusted folders that exist, not for the others", async () => {
    const { api } = setup({
      folders: [
        folder({ workspace_id: APP, name: "app" }),
        folder({ workspace_id: SITE, name: "aki", policy: "existing_readonly" }),
      ],
    });
    await screen.findByText("Not trusted");
    expect(api.cleanup.mock.calls.map((call) => call[0])).toEqual([APP]);
  });
});

describe("pages", () => {
  const wt = tree({ branch: "viki/spike", name: "spike" });

  test("a project name opens the project page, a worktree name its page", async () => {
    const { onSelect } = setup({ worktrees: [wt] });
    await screen.findByText("spike");
    fireEvent.click(screen.getByRole("button", { name: "spike" }));
    expect(onSelect).toHaveBeenLastCalledWith({
      kind: "worktree",
      workspaceId: APP,
      worktreeId: wt.worktree_id,
    });
    expect(screen.getByText(`worktree page ${wt.worktree_id}`)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "app" }));
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "project", workspaceId: APP });
    expect(screen.getByText(`project page ${APP}`)).toBeTruthy();
  });

  test("an open worktree page whose worktree is gone shows its project's page", async () => {
    const { view } = setup({
      worktrees: [wt],
      selection: { kind: "worktree", workspaceId: APP, worktreeId: wt.worktree_id },
      renderWorktree: () => null,
    });
    await screen.findByText("spike");
    expect(view.getByText(`project page ${APP}`)).toBeTruthy();
  });

  test("the chosen row is marked as the current page", async () => {
    setup({
      worktrees: [wt],
      selection: { kind: "worktree", workspaceId: APP, worktreeId: wt.worktree_id },
    });
    await screen.findByText("spike");
    expect(screen.getByRole("button", { name: "spike" }).getAttribute("aria-current")).toBe("page");
    expect(screen.getByRole("button", { name: "app" }).getAttribute("aria-current")).toBeNull();
  });

  test("wide: the tree and the page sit side by side with no back button", async () => {
    setup({ worktrees: [wt], selection: { kind: "project", workspaceId: APP } });
    await screen.findByText("spike");
    expect(screen.getByText(`project page ${APP}`)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "← Projects" })).toBeNull();
  });

  test("narrow: with nothing chosen only the tree shows", async () => {
    narrow();
    setup({ worktrees: [wt] });
    await screen.findByText("spike");
    expect(screen.queryByRole("button", { name: "← Projects" })).toBeNull();
  });

  test("narrow: a chosen page replaces the tree and ← Projects brings it back", async () => {
    narrow();
    const { onSelect } = setup({ worktrees: [wt] });
    fireEvent.click(await screen.findByRole("button", { name: "spike" }));
    expect(screen.getByText(`worktree page ${wt.worktree_id}`)).toBeTruthy();
    expect(screen.queryByText("Nothing needs you.")).toBeNull();
    expect(document.querySelector(".projects-tree")).toBeNull();
    // Alone, the page fills the view: no two columns.
    expect(document.querySelector(".projects-view")?.getAttribute("data-page")).toBe("none");
    fireEvent.click(screen.getByRole("button", { name: "← Projects" }));
    expect(onSelect).toHaveBeenLastCalledWith(null);
    expect(screen.getByText("Nothing needs you.")).toBeTruthy();
  });

  test("a page can move to another project through the tools it is given", async () => {
    const { onSelect } = setup({ selection: { kind: "project", workspaceId: APP } });
    await screen.findByText(`project page ${APP}`);
    fireEvent.click(screen.getByRole("button", { name: "page to site" }));
    expect(onSelect).toHaveBeenLastCalledWith({ kind: "project", workspaceId: SITE });
  });

  test("a page opens New worktree with a name and a first message filled", async () => {
    setup({ selection: { kind: "project", workspaceId: APP } });
    fireEvent.click(await screen.findByRole("button", { name: "page new" }));
    const dialog = screen.getByRole("dialog", { name: "New worktree" });
    expect((within(dialog).getByLabelText("Name") as HTMLInputElement).value).toBe("issue-12");
    expect(
      (within(dialog).getByLabelText("First message (not sent)") as HTMLTextAreaElement).value,
    ).toBe("Fix #12");
  });

  test("a second New worktree leaves the open form as it is", async () => {
    setup({ selection: { kind: "project", workspaceId: APP } });
    const page = await screen.findByRole("button", { name: "page new" });
    fireEvent.click(page);
    const dialog = screen.getByRole("dialog", { name: "New worktree" });
    const name = within(dialog).getByLabelText("Name") as HTMLInputElement;
    fireEvent.change(name, { target: { value: "typed" } });
    fireEvent.click(page);
    expect(name.value).toBe("typed");
    expect(name.isConnected).toBe(true);
  });
});

describe("New worktree", () => {
  test("the header's button is off on the page of a project that cannot take one", () => {
    setup({
      folders: [
        folder({ workspace_id: APP, name: "app" }),
        folder({ workspace_id: SITE, name: "site", policy: "existing_readonly" }),
      ],
      selection: { kind: "project", workspaceId: SITE },
    });
    const head = within(document.querySelector(".page-head") as HTMLElement);
    const button = head.getByRole("button", { name: "New worktree" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe("Not trusted");
  });

  const made = tree({ branch: "viki/fix-login", name: "fix-login" });

  async function startCreate(s: ReturnType<typeof setup>) {
    await screen.findByText("No worktrees yet.");
    fireEvent.click(screen.getAllByRole("button", { name: "New worktree" })[0] as HTMLElement);
    const dialog = screen.getByRole("dialog", { name: "New worktree" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "fix-login" } });
    fireEvent.change(within(dialog).getByLabelText("First message (not sent)"), {
      target: { value: "Fix the redirect." },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Create worktree" }));
    return s;
  }

  const REMOVED = "This project was removed. Choose another one.";

  test("a project the view can no longer make a worktree in says so instead of doing nothing", async () => {
    const s = setup({
      folders: [folder({ workspace_id: APP, name: "app", root_physical_id: "" })],
    });
    await startCreate(s);
    expect(screen.getByRole("alert").textContent).toBe(REMOVED);
    expect(s.api.create).not.toHaveBeenCalled();
    expect(s.onCreated).not.toHaveBeenCalled();
    expect(s.onUnopened).toHaveBeenCalledExactlyOnceWith("Fix the redirect.");
  });

  test("Also in with one project that can no longer be used says so and makes none", async () => {
    const startSession = vi.fn(async () => null);
    const s = setup({
      folders: [
        folder({ workspace_id: APP, name: "app" }),
        folder({ workspace_id: SITE, name: "site", root_physical_id: "" }),
      ],
      startSession,
    });
    await screen.findAllByText("No worktrees yet.");
    fireEvent.click(screen.getAllByRole("button", { name: "New worktree" })[0] as HTMLElement);
    const dialog = screen.getByRole("dialog", { name: "New worktree" });
    fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "fix-login" } });
    fireEvent.click(within(dialog).getByRole("checkbox", { name: "site" }));
    fireEvent.click(within(dialog).getByRole("button", { name: "Create worktree" }));
    expect(screen.getByRole("alert").textContent).toBe(REMOVED);
    expect(startSession).not.toHaveBeenCalled();
    expect(s.api.create).not.toHaveBeenCalled();
  });

  test("Create closes the dialog at once, shows a pending row, and opens the chat when made", async () => {
    let finish: (w: WorktreeJson) => void = () => {};
    const s = setup({
      create: () => new Promise<WorktreeJson>((resolve) => (finish = resolve)),
    });
    await startCreate(s);
    expect(screen.queryByRole("dialog")).toBeNull();
    const row = rowOf("fix-login");
    expect(row.dataset.stage).toBe("setting_up");
    expect(within(row).getByText("Setting up")).toBeTruthy();
    expect(within(row).getByText("Creating the worktree…")).toBeTruthy();
    expect(within(row).queryByRole("button", { name: "fix-login" })).toBeNull();
    expect(s.api.create).toHaveBeenCalledWith(APP, {
      policy_revision: 3,
      root_physical_id: "phys-1",
      name: "fix-login",
    });
    expect(s.onCreated).not.toHaveBeenCalled();
    await act(async () => finish(made));
    expect(s.onCreated).toHaveBeenCalledWith(made, "Fix the redirect.");
  });

  test("a refusal shows its words with Retry; Retry sends the same form and opens the chat", async () => {
    let attempt = 0;
    const s = setup({
      create: async () => {
        attempt += 1;
        if (attempt === 1) throw new RootsApiError("low_disk");
        return made;
      },
    });
    await startCreate(s);
    const row = await waitFor(() => {
      const found = rowOf("fix-login");
      expect(found.dataset.stage).toBe("needs_you");
      return found;
    });
    expect(within(row).getByText("Less than 5 GB free in the work home.")).toBeTruthy();
    expect(s.onCreated).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(within(row).getByRole("button", { name: "Retry" })));
    expect(s.api.create).toHaveBeenCalledTimes(2);
    expect(s.api.create.mock.calls[1]).toEqual(s.api.create.mock.calls[0]);
    await waitFor(() => expect(s.onCreated).toHaveBeenCalledWith(made, "Fix the redirect."));
    expect(document.querySelector('.projects-row[data-stage="needs_you"]')).toBeNull();
  });

  test("Retry from a page's tools opens the chat with the first message", async () => {
    let attempt = 0;
    const s = setup({
      selection: { kind: "project", workspaceId: APP },
      create: async () => {
        attempt += 1;
        if (attempt === 1) throw new RootsApiError("low_disk");
        return made;
      },
    });
    await startCreate(s);
    await waitFor(() => expect(rowOf("fix-login").dataset.stage).toBe("needs_you"));
    expect(s.onCreated).not.toHaveBeenCalled();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "page retry" })));
    await waitFor(() => expect(s.onCreated).toHaveBeenCalledWith(made, "Fix the redirect."));
  });

  test("Retry from the summary's next button is answered here, not by the app", async () => {
    let attempt = 0;
    const s = setup({
      create: async () => {
        attempt += 1;
        if (attempt === 1) throw new RootsApiError("low_disk");
        return made;
      },
    });
    await startCreate(s);
    await waitFor(() => expect(rowOf("fix-login").dataset.stage).toBe("needs_you"));
    const next = document.querySelector(".projects-next") as HTMLElement;
    expect(next.textContent).toContain("Retry");
    await act(async () => fireEvent.click(next));
    await waitFor(() => expect(s.onCreated).toHaveBeenCalledWith(made, "Fix the redirect."));
    expect(s.onAction).not.toHaveBeenCalled();
  });

  test.each(["name_taken", "branch_exists", "invalid_base"])(
    "Retry after %s opens the form again, and Create replaces the refused row",
    async (code) => {
      let attempt = 0;
      const s = setup({
        create: async () => {
          attempt += 1;
          if (attempt === 1) throw new RootsApiError(code);
          return made;
        },
      });
      await screen.findByText("No worktrees yet.");
      fireEvent.click(screen.getAllByRole("button", { name: "New worktree" })[0] as HTMLElement);
      const typed: [string, string][] = [
        ["Name", "fix-login"],
        ["Purpose", "Safari login loop"],
        ["First message (not sent)", "Fix the redirect."],
      ];
      for (const [label, value] of typed)
        fireEvent.change(screen.getByLabelText(label), { target: { value } });
      fireEvent.click(screen.getByRole("radio", { name: "Branch" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Branch" }), {
        target: { value: "release/2" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Create worktree" }));
      const retry = await screen.findByRole("button", { name: "Retry" });
      fireEvent.click(retry);
      for (const [label, value] of typed)
        expect(screen.getByLabelText<HTMLInputElement>(label).value).toBe(value);
      expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Branch" }).value).toBe(
        "release/2",
      );
      expect(s.api.create).toHaveBeenCalledTimes(1);

      // Cancel changes nothing: the row and its form stay.
      fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
      expect(rowOf("fix-login").dataset.stage).toBe("needs_you");
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "fix-login-2" } });
      await act(async () =>
        fireEvent.click(screen.getByRole("button", { name: "Create worktree" })),
      );
      expect(s.api.create).toHaveBeenLastCalledWith(APP, {
        policy_revision: 3,
        root_physical_id: "phys-1",
        name: "fix-login-2",
        base: "release/2",
        purpose: "Safari login loop",
      });
      await waitFor(() => expect(s.onCreated).toHaveBeenCalledWith(made, "Fix the redirect."));
      expect(s.store.getSnapshot().pending).toEqual([]);
      expect(s.onUnopened).not.toHaveBeenCalled();
    },
  );

  test("Dismiss of a refused creation gives the app its first message", async () => {
    const s = setup({ create: async () => Promise.reject(new RootsApiError("name_taken")) });
    await startCreate(s);
    fireEvent.click(await screen.findByRole("button", { name: "Dismiss" }));
    expect(s.onUnopened).toHaveBeenCalledExactlyOnceWith("Fix the redirect.");
    expect(document.querySelector(".projects-row")).toBeNull();
  });

  test("a worktree made while the form is open again leaves the form and its text there", async () => {
    let finish: (w: WorktreeJson) => void = () => {};
    const s = setup({
      create: () => new Promise<WorktreeJson>((resolve) => (finish = resolve)),
    });
    await startCreate(s);
    expect(s.formOpen.current).toBe(false);
    fireEvent.click(screen.getAllByRole("button", { name: "New worktree" })[0] as HTMLElement);
    expect(s.formOpen.current).toBe(true);
    fireEvent.change(screen.getByLabelText("Purpose"), { target: { value: "Second one" } });
    await act(async () => finish(made));
    expect(screen.getByLabelText<HTMLInputElement>("Purpose").value).toBe("Second one");
    expect(s.onCreated).not.toHaveBeenCalled();
    expect(s.onUnopened).toHaveBeenCalledExactlyOnceWith("Fix the redirect.");
    s.view.unmount();
    expect(s.formOpen.current).toBe(false);
  });

  test("beside an open page only a failed creation, which has no page, keeps its reason and buttons", async () => {
    // jsdom loads no stylesheet; it does compute `display` from one that a test adds.
    const sheet = document.head.appendChild(document.createElement("style"));
    sheet.textContent = readCss(import.meta.url, "Projects.css");
    const shown = (name: string) => {
      fireEvent.click(screen.getByRole("button", { name: "Storage" }));
      return [".projects-row-why", ".projects-row-actions"].map((part) => {
        const found = rowOf(name).querySelector(part);
        return found !== null && getComputedStyle(found).display !== "none";
      });
    };
    try {
      const s = setup({
        create: async () => {
          throw new RootsApiError("name_taken");
        },
      });
      await startCreate(s);
      await waitFor(() => expect(rowOf("fix-login").dataset.stage).toBe("needs_you"));
      expect(shown("fix-login")).toEqual([true, true]);
      cleanup();
      setup({
        worktrees: [made],
        roots: [root("s", APP, made.worktree_id)],
        activity: { s: "needs" },
      });
      await waitFor(() => expect(rowOf(made.name as string).dataset.stage).toBe("needs_you"));
      expect(shown(made.name as string)).toEqual([false, false]);
    } finally {
      sheet.remove();
    }
  });

  test("an unknown refusal reads the generic line, and Dismiss drops the row", async () => {
    const s = setup({
      create: async () => {
        throw new RootsApiError("something_new");
      },
    });
    await startCreate(s);
    const row = await waitFor(() => {
      const found = rowOf("fix-login");
      expect(found.dataset.stage).toBe("needs_you");
      return found;
    });
    expect(within(row).getByText("The worktree could not be made. Try again.")).toBeTruthy();
    fireEvent.click(within(row).getByRole("button", { name: "Dismiss" }));
    expect(document.querySelector(".projects-row")).toBeNull();
  });

  test("the chat does not open when the user has moved to another page meanwhile", async () => {
    let finish: (w: WorktreeJson) => void = () => {};
    const other = tree({ branch: "viki/other", name: "other" });
    const s = setup({
      worktrees: [other],
      create: () => new Promise<WorktreeJson>((resolve) => (finish = resolve)),
    });
    await screen.findByText("other");
    fireEvent.click(screen.getAllByRole("button", { name: "New worktree" })[0] as HTMLElement);
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "fix-login" } });
    fireEvent.click(screen.getByRole("button", { name: "Create worktree" }));
    fireEvent.click(screen.getByRole("button", { name: "other" }));
    await act(async () => finish(made));
    expect(s.onCreated).not.toHaveBeenCalled();
    expect(s.onUnopened).not.toHaveBeenCalled();
  });

  test("once the view is gone the chat does not open and the app gets the first message", async () => {
    let finish: (w: WorktreeJson) => void = () => {};
    const s = setup({
      create: () => new Promise<WorktreeJson>((resolve) => (finish = resolve)),
    });
    await startCreate(s);
    s.view.unmount();
    await act(async () => finish(made));
    expect(s.onCreated).not.toHaveBeenCalled();
    expect(s.onUnopened).toHaveBeenCalledExactlyOnceWith("Fix the redirect.");
  });

  describe("Also in", () => {
    const two = [
      folder({ workspace_id: APP, name: "app" }),
      folder({
        workspace_id: SITE,
        name: "site",
        root: "C:/code/site",
        root_physical_id: "phys-2",
      }),
    ];

    async function fill(): Promise<HTMLElement> {
      await screen.findAllByText("No worktrees yet.");
      fireEvent.click(screen.getAllByRole("button", { name: "New worktree" })[0] as HTMLElement);
      const dialog = screen.getByRole("dialog", { name: "New worktree" });
      fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "add-search" } });
      fireEvent.change(within(dialog).getByLabelText("First message (not sent)"), {
        target: { value: "Search everywhere." },
      });
      return dialog;
    }

    test("without a start the dialog offers no Also in", async () => {
      setup({ folders: two });
      const dialog = await fill();
      expect(within(dialog).queryByRole("checkbox")).toBeNull();
    });

    test("ticked projects start one task through the app's start, with the first message", async () => {
      const startSession = vi.fn(
        async (record: (id: string) => Promise<void>, _draft: string | undefined) => {
          await record("s-new");
          return null;
        },
      );
      const app = tree({ branch: "viki/add-search", name: "add-search" });
      const site = tree({ branch: "viki/add-search", name: "add-search", workspace_id: SITE });
      const s = setup({
        folders: two,
        startSession,
        startTask: async () => ({
          root: root("s-new", APP, app.worktree_id),
          worktrees: [app, site],
        }),
      });
      const dialog = await fill();
      fireEvent.click(within(dialog).getByRole("checkbox", { name: "site" }));
      await act(async () => {
        fireEvent.click(within(dialog).getByRole("button", { name: "Create worktree" }));
      });
      expect(startSession).toHaveBeenCalledTimes(1);
      expect(startSession.mock.calls[0]?.[1]).toBe("Search everywhere.");
      expect(s.api.startTask).toHaveBeenCalledWith({
        session_id: "s-new",
        name: "add-search",
        folders: [
          { workspace_id: APP, policy_revision: 3, root_physical_id: "phys-1" },
          { workspace_id: SITE, policy_revision: 3, root_physical_id: "phys-2" },
        ],
      });
      expect(s.api.create).not.toHaveBeenCalled();
      expect(s.onCreated).not.toHaveBeenCalled();
      expect(s.store.getSnapshot().pending).toEqual([]);
    });

    /** Also in for both projects, refused with `error`. */
    async function refused(error: RootsApiError) {
      const startSession = vi.fn(async (_record: unknown, _draft: string | undefined) => error);
      const s = setup({ folders: two, startSession });
      const dialog = await fill();
      fireEvent.click(within(dialog).getByRole("checkbox", { name: "site" }));
      await act(async () => {
        fireEvent.click(within(dialog).getByRole("button", { name: "Create worktree" }));
      });
      return { ...s, startSession };
    }

    test("Retry after one project refused the name opens the form with every project", async () => {
      const s = await refused(new RootsApiError("name_taken", SITE));
      fireEvent.click(screen.getByRole("button", { name: "Retry" }));
      const dialog = within(screen.getByRole("dialog", { name: "New worktree" }));
      expect(dialog.getByLabelText<HTMLSelectElement>("Project").value).toBe(APP);
      expect(dialog.getByRole<HTMLInputElement>("checkbox", { name: "site" }).checked).toBe(true);
      expect(dialog.getByLabelText<HTMLTextAreaElement>("First message (not sent)").value).toBe(
        "Search everywhere.",
      );
      fireEvent.change(dialog.getByLabelText("Name"), { target: { value: "add-search-2" } });
      await act(async () => {
        fireEvent.click(dialog.getByRole("button", { name: "Create worktree" }));
      });
      expect(s.startSession).toHaveBeenCalledTimes(2);
      expect(s.store.getSnapshot().pending.map((row) => row.form.name)).toEqual(["add-search-2"]);
    });

    test("a start whose answer was lost gives the first message back once its trees are found", async () => {
      const app = tree({ branch: "viki/add-search", name: "add-search" });
      const site = tree({ branch: "viki/add-search", name: "add-search", workspace_id: SITE });
      const worktrees: WorktreeJson[] = [];
      const roots: SessionRootJson[] = [];
      const s = setup({
        folders: two,
        worktrees,
        rootsRead: async () => ({ roots, truncated: false }),
        startSession: async (record) => {
          try {
            await record("s-new");
            return null;
          } catch (error) {
            return error as RootsApiError;
          }
        },
        startTask: async () => {
          worktrees.push(app, site);
          roots.push({
            ...root("s-new", APP, app.worktree_id),
            additional_workspace_ids: [SITE],
            additional_worktree_ids: [site.worktree_id],
          });
          throw new RootsApiError("unavailable");
        },
      });
      const dialog = await fill();
      fireEvent.click(within(dialog).getByRole("checkbox", { name: "site" }));
      await act(async () => {
        fireEvent.click(within(dialog).getByRole("button", { name: "Create worktree" }));
      });
      await waitFor(() => expect(s.store.getSnapshot().pending).toEqual([]));
      expect(s.onUnopened).toHaveBeenCalledExactlyOnceWith("Search everywhere.");
    });

    test("dismissing every row of one start keeps its first message once", async () => {
      const s = await refused(new RootsApiError("low_disk"));
      const buttons = screen.getAllByRole("button", { name: "Dismiss" });
      expect(buttons).toHaveLength(2);
      fireEvent.click(buttons[0] as HTMLElement);
      expect(s.onUnopened).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      expect(s.onUnopened).toHaveBeenCalledExactlyOnceWith("Search everywhere.");
    });
  });

  test("the header button is off, and says why, when no project can take a worktree", async () => {
    setup({ folders: [folder({ workspace_id: APP, name: "aki", policy: "existing_readonly" })] });
    await screen.findByText("Not trusted");
    const header = screen.getAllByRole("button", { name: "New worktree" })[0] as HTMLButtonElement;
    expect(header.disabled).toBe(true);
    expect(header.title).toBe("Add a project first, or trust one in the list.");
    cleanup();
    setup();
    await screen.findByText("No worktrees yet.");
    expect(
      screen.getAllByRole("button", { name: "New worktree" }).map((button) => button.title),
    ).toEqual(["", ""]);
  });
});

describe("git health", () => {
  test("window focus nudges the plan's projects, and stops once the view is gone", async () => {
    const s = setup({
      folders: [
        folder({ workspace_id: APP, name: "app" }),
        folder({ workspace_id: SITE, name: "site", root_physical_id: "phys-2" }),
      ],
    });
    const nudge = vi.spyOn(s.store, "nudge");
    await screen.findAllByText("No worktrees yet.");
    fireEvent.focus(window);
    expect(nudge).toHaveBeenCalledWith([APP, SITE]);
    s.view.unmount();
    nudge.mockClear();
    fireEvent.focus(window);
    expect(nudge).not.toHaveBeenCalled();
  });

  test("Retry passes its options on to the store and still opens the chat", async () => {
    const s = setup({ create: async () => Promise.reject(new RootsApiError("low_disk")) });
    const retry = vi.spyOn(s.store, "retry");
    await screen.findByText("No worktrees yet.");
    await act(async () => {
      void s.store.create(
        { workspaceId: APP, policyRevision: 3, rootPhysicalId: "phys-1" },
        { name: "fix" },
      );
    });
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    // The project as it is now goes along: its trust may have changed since.
    const options = retry.mock.calls[0]?.[1];
    expect(retry.mock.calls[0]?.[0]).toBe("pending-1");
    expect(options?.targetOf?.(APP)).toMatchObject({ workspaceId: APP, rootPhysicalId: "phys-1" });
  });
});

describe("storage", () => {
  const wt = tree({ branch: "viki/spike", name: "spike" });

  test("the header's Storage button opens the storage pane beside the tree", async () => {
    setup({ worktrees: [wt] });
    await screen.findByText("spike");
    expect(screen.queryByText("storage page")).toBeNull();
    const root = () => document.querySelector(".projects-view");
    expect(root()?.getAttribute("data-page")).toBe("none");
    fireEvent.click(screen.getByRole("button", { name: "Storage" }));
    expect(screen.getByText("storage page")).toBeTruthy();
    expect(screen.getByRole("button", { name: "spike" })).toBeTruthy();
    // The two-column layout keys on this attribute: the pane lands beside the tree, not under it.
    expect(root()?.getAttribute("data-page")).toBe("open");
  });

  test("opening the Storage pane reads the sizes again", async () => {
    const { store } = setup({ worktrees: [wt] });
    await screen.findByText("spike");
    const changed = vi.spyOn(store, "storageChanged");
    fireEvent.click(screen.getByRole("button", { name: "Storage" }));
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test("picking a row closes the storage pane and shows that row's page", async () => {
    const { onSelect } = setup({ worktrees: [wt] });
    await screen.findByText("spike");
    fireEvent.click(screen.getByRole("button", { name: "Storage" }));
    fireEvent.click(screen.getByRole("button", { name: "spike" }));
    expect(screen.queryByText("storage page")).toBeNull();
    expect(onSelect).toHaveBeenLastCalledWith({
      kind: "worktree",
      workspaceId: APP,
      worktreeId: wt.worktree_id,
    });
    expect(screen.getByText(`worktree page ${wt.worktree_id}`)).toBeTruthy();
  });

  test("the pane's tools reach the store's storageChanged", async () => {
    const { store } = setup({ worktrees: [wt] });
    await screen.findByText("spike");
    const changed = vi.spyOn(store, "storageChanged");
    fireEvent.click(screen.getByRole("button", { name: "Storage" }));
    changed.mockClear();
    fireEvent.click(screen.getByText("storage page"));
    expect(changed).toHaveBeenCalledTimes(1);
  });

  test("a page chosen elsewhere replaces the storage pane", async () => {
    setup({ worktrees: [wt] });
    await screen.findByText("spike");
    fireEvent.click(screen.getByRole("button", { name: "Storage" }));
    fireEvent.click(screen.getByRole("button", { name: "app" }));
    expect(screen.queryByText("storage page")).toBeNull();
    expect(screen.getByText(`project page ${APP}`)).toBeTruthy();
  });
});
