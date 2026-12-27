import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { CodeApi } from "../../clients/code/codeApi";
import type { IssuesApi } from "../../clients/code/issuesApi";
import type { RootsApi } from "../../clients/code/rootsApi";
import type { ProjectGroup } from "../../state/projects";
import { ProjectPage, type ProjectPageProps } from "./ProjectPage";

const seen = vi.hoisted(() => ({
  table: [] as Record<string, unknown>[],
  sidebar: [] as Record<string, unknown>[],
  quick: [] as Record<string, unknown>[],
  issues: [] as Record<string, unknown>[],
}));

vi.mock("./WorktreeTable", () => ({
  WorktreeTable: (props: Record<string, unknown>) => {
    seen.table.push(props);
    return <p>table-inner</p>;
  },
}));
vi.mock("../Workbench/CodeSidebar", () => ({
  codeFolderKey: () => "key-1",
  CodeSidebar: (props: Record<string, unknown>) => {
    seen.sidebar.push(props);
    return <p>sidebar-inner</p>;
  },
}));
vi.mock("../Workbench/QuickOpen", () => ({
  QuickOpen: (props: Record<string, unknown>) => {
    seen.quick.push(props);
    return <p>quick-inner</p>;
  },
}));
vi.mock("../Workbench/Issues", () => ({
  Issues: (props: Record<string, unknown>) => {
    seen.issues.push(props);
    return <p>issues-inner</p>;
  },
}));

const W = "00000000-0000-4000-8000-0000000000a1";

const folder = (over: Partial<WorkspaceJson> = {}) =>
  ({
    workspace_id: W,
    kind: "code",
    name: "viki-agent",
    policy: "ordinary",
    policy_revision: 3,
    root: "C:/code/viki-agent",
    root_available: true,
    root_physical_id: "1:2",
    ...over,
  }) as WorkspaceJson;

const group = (over: Partial<ProjectGroup> = {}): ProjectGroup => ({
  workspaceId: W,
  name: "viki-agent",
  root: "C:/code/viki-agent",
  gone: false,
  trusted: true,
  mergedCheck: "ok",
  mainChats: { count: 0, waitingId: null, runningId: null },
  rows: [],
  ...over,
});

const tools = () => ({
  openNewWorktree: vi.fn(() => true),
  dismiss: vi.fn(),
  select: vi.fn(),
  close: vi.fn(),
  retry: vi.fn(),
});

function props(over: Partial<ProjectPageProps> = {}): ProjectPageProps {
  return {
    folder: folder(),
    group: group(),
    tools: tools(),
    rootsApi: {} as RootsApi,
    codeApi: {} as CodeApi,
    issuesApi: {
      view: vi.fn(async (_w: string, _t: string | null, n: number) => ({ number: n })),
    } as unknown as IssuesApi,
    selected: null,
    onOpenFile: vi.fn(),
    onOpenUrl: vi.fn(),
    onStartSession: vi.fn(async () => null),
    onOpenChat: vi.fn(),
    onOpenTrust: vi.fn(),
    onRetry: vi.fn(),
    onDismiss: vi.fn(),
    settings: <p>settings-inner</p>,
    ...over,
  };
}

beforeEach(() => {
  for (const list of Object.values(seen)) list.length = 0;
});
afterEach(cleanup);

type Seen = Record<
  string, // biome-ignore lint/suspicious/noExplicitAny: captured props of mocked children
  any
>;
const last = (list: Record<string, unknown>[]) => list[list.length - 1] as Seen;

describe("ProjectPage header", () => {
  test("names the project, its trust and its folder", () => {
    render(<ProjectPage {...props()} />);
    expect(screen.getByRole("heading", { name: "viki-agent" })).toBeTruthy();
    expect(screen.getByText("Trusted")).toBeTruthy();
    expect(screen.getByText("C:/code/viki-agent")).toBeTruthy();
  });

  test("an untrusted project says so", () => {
    render(<ProjectPage {...props({ folder: folder({ policy: "existing_readonly" }) })} />);
    expect(screen.getByText("Not trusted")).toBeTruthy();
  });

  test.each([
    ["an untrusted project", { policy: "existing_readonly" }, "Not trusted"],
    ["a protected project", { policy: "protected" }, "Protected"],
    ["a project whose folder is gone", { root_available: false }, "Folder not found"],
  ] as const)("New worktree is off for %s and says why", (_name, over, why) => {
    render(<ProjectPage {...props({ folder: folder(over) })} />);
    const button = screen.getByRole("button", { name: "New worktree" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(button.title).toBe(why);
  });

  test("New worktree starts for this project", () => {
    const p = props();
    render(<ProjectPage {...p} />);
    fireEvent.click(screen.getByRole("button", { name: "New worktree" }));
    expect(p.tools.openNewWorktree).toHaveBeenCalledWith({ workspaceId: W });
  });
});

describe("ProjectPage tabs", () => {
  test("opens on Worktrees and offers the four tabs", () => {
    render(<ProjectPage {...props()} />);
    const names = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(names).toEqual(["Worktrees", "Files", "Issues", "Settings"]);
    expect(screen.getByRole("tablist", { name: "Project sections" })).toBeTruthy();
    expect(screen.getByRole("tab", { name: "Worktrees" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByText("table-inner")).toBeTruthy();
    expect(screen.queryByText("sidebar-inner")).toBeNull();
  });

  test("the table gets the group and the app's callbacks", () => {
    const p = props();
    render(<ProjectPage {...p} />);
    const table = last(seen.table);
    expect(table.api).toBe(p.rootsApi);
    expect(table.folder).toBe(p.folder);
    expect(table.group).toBe(p.group);
    table.onOpenWorktree("wt-1");
    expect(p.tools.select).toHaveBeenCalledWith({
      kind: "worktree",
      workspaceId: W,
      worktreeId: "wt-1",
    });
    table.onTrust();
    expect(p.onOpenTrust).toHaveBeenCalledWith(W);
    expect(table.onStartSession).toBe(p.onStartSession);
    expect(table.onOpenChat).toBe(p.onOpenChat);
    expect(table.onRetry).toBe(p.onRetry);
    expect(table.onDismiss).toBe(p.onDismiss);
  });

  test("passes the outside API and limit callback through", () => {
    const outsideApi = {} as never;
    const onRaiseLimit = vi.fn();
    render(<ProjectPage {...props({ outsideApi, onRaiseLimit })} />);
    expect(last(seen.table).outsideApi).toBe(outsideApi);
    expect(last(seen.table).onRaiseLimit).toBe(onRaiseLimit);
  });

  test("Files shows the sidebar for this folder and quick open", () => {
    const p = props();
    render(<ProjectPage {...p} />);
    fireEvent.click(screen.getByRole("tab", { name: "Files" }));
    expect(screen.getByText("sidebar-inner")).toBeTruthy();
    expect(screen.getByText("quick-inner")).toBeTruthy();
    const sidebar = last(seen.sidebar);
    expect(sidebar.folder).toBe(p.folder);
    expect(sidebar.onOpen).toBe(p.onOpenFile);
    const quick = last(seen.quick);
    expect(quick.workspaceId).toBe(W);
    expect(quick.enabled).toBe(true);
    quick.onSelectFile("src/a.ts");
    expect(p.onOpenFile).toHaveBeenCalledWith({
      api: p.codeApi,
      folder: p.folder,
      folderKey: "key-1",
      path: "src/a.ts",
      withDiff: false,
    });
  });

  test("quick open is off for an untrusted project", () => {
    render(<ProjectPage {...props({ folder: folder({ policy: "protected" }) })} />);
    fireEvent.click(screen.getByRole("tab", { name: "Files" }));
    expect(last(seen.quick).enabled).toBe(false);
  });
});

describe("ProjectPage issues", () => {
  test("an issue starts a New worktree named issue-<n> with the draft", async () => {
    const p = props();
    render(<ProjectPage {...p} />);
    fireEvent.click(screen.getByRole("tab", { name: "Issues" }));
    const issues = last(seen.issues);
    expect(issues.folder).toBe(p.folder);
    expect(issues.api).toBe(p.issuesApi);
    const code = await issues.onStartSession(
      { workspace_id: W, worktree_id: null },
      "the draft",
      42,
    );
    expect(code).toBeNull();
    expect(p.tools.openNewWorktree).toHaveBeenCalledWith({
      workspaceId: W,
      name: "issue-42",
      firstMessage: "the draft",
    });
    expect(p.onStartSession).not.toHaveBeenCalled();
    vi.mocked(p.tools.openNewWorktree).mockReturnValue(false);
    expect(await issues.onStartSession({ workspace_id: W, worktree_id: null }, "x", 42)).toBe(
      "form_open",
    );
  });

  test("without an issues client there is no Issues tab", () => {
    const { issuesApi: _issues, ...rest } = props();
    render(<ProjectPage {...rest} />);
    const names = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(names).toEqual(["Worktrees", "Files", "Settings"]);
  });

  test("nothing reads issues until the Issues tab is opened", () => {
    render(<ProjectPage {...props()} />);
    expect(seen.issues).toHaveLength(0);
    fireEvent.click(screen.getByRole("tab", { name: "Issues" }));
    expect(seen.issues.length).toBeGreaterThan(0);
  });
});

describe("ProjectPage shared chip", () => {
  test("a project vault chats share says so in its header", () => {
    render(<ProjectPage {...props({ shared: true })} />);
    expect(screen.getByText("Shared with vault chats")).toBeTruthy();
  });

  test("an unshared project has no such chip", () => {
    render(<ProjectPage {...props()} />);
    expect(screen.queryByText("Shared with vault chats")).toBeNull();
  });
});

describe("ProjectPage given a settings section", () => {
  test("the Settings tab shows it, and nothing else", () => {
    render(<ProjectPage {...props({ folder: folder({ policy: "protected" }) })} />);
    expect(screen.queryByText("settings-inner")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "Settings" }));
    expect(screen.getByText("settings-inner")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Manage trust" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Trust this project" })).toBeNull();
  });

  test("initialTab opens that tab", () => {
    render(<ProjectPage {...props({ initialTab: "settings" })} />);
    expect(screen.getByRole("tab", { name: "Settings" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByText("settings-inner")).toBeTruthy();
    expect(screen.queryByText("table-inner")).toBeNull();
  });

  test("initialTab Files opens the files", () => {
    render(<ProjectPage {...props({ initialTab: "files" })} />);
    expect(screen.getByText("sidebar-inner")).toBeTruthy();
  });

  test("an initialTab the page does not offer falls back to Worktrees", () => {
    const { issuesApi: _issues, ...rest } = props();
    render(<ProjectPage {...rest} initialTab="issues" />);
    expect(screen.getByRole("tab", { name: "Worktrees" }).getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByText("table-inner")).toBeTruthy();
  });
});
