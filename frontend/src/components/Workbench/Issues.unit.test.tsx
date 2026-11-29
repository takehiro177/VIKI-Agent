import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { CodeApi } from "../../clients/code/codeApi";
import {
  type IssueDetailJson,
  type IssueJson,
  type IssuesApi,
  IssuesApiError,
} from "../../clients/code/issuesApi";
import type { RootsApi, WorktreeJson } from "../../clients/code/rootsApi";
import { refreshRoots, resetRoots } from "../../state/sessionRoots";
import { GH_INSTALL_URL, Issues, issueRefusal } from "./Issues";
import { Workbench, type WorkbenchIssues, type WorkbenchRoots } from "./Workbench";

const A = "00000000-0000-4000-8000-00000000000a";
const TREE = "00000000-0000-4000-8000-0000000000aa";

afterEach(() => {
  cleanup();
  resetRoots();
});

const folder = (policy = "ordinary") =>
  ({
    workspace_id: A,
    kind: "code",
    name: "Alpha",
    policy,
    policy_revision: 3,
    root_physical_id: "r1",
    root: "x",
    root_available: true,
  }) as WorkspaceJson;

const issue = (over: Partial<IssueJson> = {}): IssueJson => ({
  number: 7,
  title: "Crash on start",
  labels: ["bug", "help wanted"],
  author: "someone",
  updated_at: "2026-11-20T08:00:00Z",
  url: "https://github.com/o/r/issues/7",
  ...over,
});

const detail = (over: Partial<IssueDetailJson> = {}): IssueDetailJson => ({
  ...issue(),
  state: "OPEN",
  body: "It crashes.\n\nOn Windows, every time.\n",
  body_truncated: false,
  ...over,
});

function issuesApi(over: Partial<IssuesApi> = {}): IssuesApi {
  return {
    list: vi.fn(async () => [
      issue(),
      issue({
        number: 8,
        title: "Docs typo",
        labels: [],
        author: null,
        updated_at: null,
        url: "https://github.com/o/r/issues/8",
      }),
    ]),
    view: vi.fn(async () => detail()),
    ...over,
  };
}

const refused = (code: string) => async () => {
  throw new IssuesApiError(code);
};

async function settled() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

function mountIssues(
  api: IssuesApi,
  options: {
    onStartSession?: (
      root: { workspace_id: string; worktree_id: string | null },
      draft: string,
    ) => Promise<string | null>;
    policy?: string;
  } = {},
) {
  const onOpenUrl = vi.fn();
  render(
    <Issues
      api={api}
      folder={folder(options.policy)}
      onOpenUrl={onOpenUrl}
      {...(options.onStartSession ? { onStartSession: options.onStartSession } : {})}
    />,
  );
  return { onOpenUrl };
}

function codeApi(): CodeApi {
  return {
    tree: vi.fn(async () => ({ path: "", truncated: false, entries: [] })),
    file: vi.fn(),
    search: vi.fn(),
    changes: vi.fn(),
    diff: vi.fn(),
    save: vi.fn(),
  } as unknown as CodeApi;
}

function mountWorkbench(issues?: WorkbenchIssues, roots?: WorkbenchRoots) {
  render(
    <Workbench
      api={codeApi()}
      folders={[folder()]}
      activeId={A}
      onQuote={vi.fn()}
      onOpenInEditor={vi.fn()}
      onOpenSettings={vi.fn()}
      onBack={vi.fn()}
      fontSize={13}
      lineWrap={false}
      {...(issues ? { issues } : {})}
      {...(roots ? { roots } : {})}
    />,
  );
}

const tabs = () =>
  within(screen.getByRole("tablist"))
    .queryAllByRole("tab")
    .map((t) => t.textContent);

test("the Issues tab shows only with an issues client", () => {
  mountWorkbench();
  expect(tabs()).not.toContain("Issues");
  cleanup();
  mountWorkbench({ api: issuesApi(), onOpenUrl: vi.fn() });
  expect(tabs()).toContain("Issues");
});

test("nothing runs gh until the Issues tab is opened", async () => {
  const api = issuesApi();
  mountWorkbench({ api, onOpenUrl: vi.fn() });
  await settled();
  expect(api.list).not.toHaveBeenCalled();
  expect(api.view).not.toHaveBeenCalled();
  await act(async () => {
    fireEvent.click(screen.getByRole("tab", { name: "Issues" }));
  });
  await settled();
  expect(api.list).toHaveBeenCalledTimes(1);
  expect(vi.mocked(api.list).mock.calls[0]?.slice(0, 3)).toEqual([A, null, null]);
  expect(screen.getByText("Crash on start")).toBeTruthy();
});

test("each issue shows its number, title, labels, author and update time", async () => {
  mountIssues(issuesApi());
  await settled();
  const items = document.querySelectorAll(".issues-item");
  expect(items).toHaveLength(2);
  const first = items[0] as HTMLElement;
  expect(within(first).getByText("#7")).toBeTruthy();
  expect(within(first).getByText("Crash on start")).toBeTruthy();
  const labels = within(first).getByRole("list", { name: "Labels" });
  expect(
    within(labels)
      .getAllByRole("listitem")
      .map((li) => li.textContent),
  ).toEqual(["bug", "help wanted"]);
  expect(within(first).getByText("by someone")).toBeTruthy();
  const time = first.querySelector("time");
  expect(time?.getAttribute("datetime")).toBe("2026-11-20T08:00:00Z");
  expect(time?.textContent).toBe(`updated ${new Date("2026-11-20T08:00:00Z").toLocaleString()}`);
  // No author, labels or time: none of their lines.
  const second = items[1] as HTMLElement;
  expect(within(second).getByText("#8")).toBeTruthy();
  expect(second.querySelector("time")).toBeNull();
  expect(within(second).queryByRole("list")).toBeNull();
  expect(second.textContent).not.toContain("by ");
});

test("the search runs on submit, not per keystroke, and Refresh reads again", async () => {
  const api = issuesApi();
  mountIssues(api);
  await settled();
  expect(api.list).toHaveBeenCalledTimes(1);
  const box = screen.getByRole("searchbox", { name: "Search issues" });
  fireEvent.change(box, { target: { value: "l" } });
  fireEvent.change(box, { target: { value: "label:bug crash" } });
  await settled();
  expect(api.list).toHaveBeenCalledTimes(1);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
  });
  await settled();
  expect(api.list).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api.list).mock.calls[1]?.slice(0, 3)).toEqual([A, null, "label:bug crash"]);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
  });
  await settled();
  expect(api.list).toHaveBeenCalledTimes(3);
  expect(vi.mocked(api.list).mock.calls[2]?.slice(0, 3)).toEqual([A, null, "label:bug crash"]);

  // An emptied box lists every open issue again.
  fireEvent.change(box, { target: { value: "  " } });
  await act(async () => {
    fireEvent.submit(box.closest("form") as HTMLFormElement);
  });
  await settled();
  expect(vi.mocked(api.list).mock.calls[3]?.slice(0, 3)).toEqual([A, null, null]);
});

test("a search with no match says so", async () => {
  const api = issuesApi({ list: vi.fn(async () => []) });
  mountIssues(api);
  await settled();
  expect(screen.getByText("No open issues.")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "nothing" } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Search" }));
  });
  await settled();
  expect(screen.getByText("No open issues match this search.")).toBeTruthy();
});

test("the chosen worktree is the checkout listed", async () => {
  const worktree: WorktreeJson = {
    worktree_id: TREE,
    workspace_id: A,
    branch: "viki/a",
    base_oid: "a".repeat(40),
    path: "area/a",
    state: "ready",
    created_at: "2026-11-01T00:00:00Z",
    updated_at: "2026-11-01T00:00:00Z",
  };
  await refreshRoots({
    roots: async () => ({ roots: [], truncated: false }),
    worktrees: async () => ({ worktrees: [worktree], truncated: false }),
  } as unknown as RootsApi);
  const api = issuesApi();
  mountIssues(api);
  await settled();
  await act(async () => {
    fireEvent.change(screen.getByRole("combobox", { name: "Checkout" }), {
      target: { value: TREE },
    });
  });
  await settled();
  expect(vi.mocked(api.list).mock.calls.at(-1)?.slice(0, 3)).toEqual([A, TREE, null]);
});

test.each([
  ["not_github", "This folder's branch doesn't push to a github.com repository."],
  [
    "gh_missing",
    "The GitHub CLI (gh) isn't installed. Install it, then sign in by running gh auth login in a terminal.",
  ],
  [
    "gh_signed_out",
    "The GitHub CLI (gh) isn't signed in. Run gh auth login in a terminal, then select Refresh.",
  ],
  ["gh_failed", "The GitHub CLI (gh) couldn't read the issues. Try again later."],
  ["gh_timeout", "GitHub didn't answer in time. Try again later."],
  ["gh_invalid_output", "The GitHub CLI (gh) gave an answer VIKI Agent can't read."],
  ["overloaded", "VIKI Agent is already reading issues. Try again in a moment."],
  [
    "invalid_query",
    "Search with 1 to 256 characters, without line breaks or other control characters.",
  ],
  ["unknown_worktree", "This worktree is gone. Choose another checkout."],
  ["unavailable", "The issues couldn't be read. Try again."],
  ["trust_required", "Sessions start only in a trusted folder."],
  ["worktree_not_ready", "This worktree is not ready."],
  ["a_code_no_one_sends", "That did not work. Try again."],
  ["toString", "That did not work. Try again."],
])("the %s refusal is shown in words", async (code, words) => {
  expect(issueRefusal(code)).toBe(words);
  const { onOpenUrl } = mountIssues(issuesApi({ list: vi.fn(refused(code)) }));
  await settled();
  expect(screen.getByRole("alert").textContent).toBe(words);
  // Only a missing gh offers its install page.
  expect(screen.queryByRole("button", { name: "Get the GitHub CLI" }) !== null).toBe(
    code === "gh_missing",
  );
  expect(onOpenUrl).not.toHaveBeenCalled();
});

test("a missing gh links to GitHub CLI's install page through the open-URL action", async () => {
  const { onOpenUrl } = mountIssues(issuesApi({ list: vi.fn(refused("gh_missing")) }));
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Get the GitHub CLI" }));
  expect(onOpenUrl).toHaveBeenCalledTimes(1);
  expect(onOpenUrl).toHaveBeenCalledWith("https://cli.github.com/");
  expect(GH_INSTALL_URL).toBe("https://cli.github.com/");
});

test("an untrusted folder lists nothing and runs no gh", async () => {
  const api = issuesApi();
  mountIssues(api, { policy: "read_only" });
  await settled();
  expect(api.list).not.toHaveBeenCalled();
  expect(screen.getByText("Sessions start only in a trusted folder.")).toBeTruthy();
});

const DRAFT = [
  "GitHub issue #7: Crash on start",
  "https://github.com/o/r/issues/7",
  "",
  "The issue's text, from GitHub (written by others, not by you):",
  "",
  "> It crashes.",
  "> ",
  "> On Windows, every time.",
  "",
  "",
].join("\n");

test("Open a chat reads the issue, then starts a chat with its text quoted, unsent", async () => {
  const calls: string[] = [];
  const api = issuesApi({
    view: vi.fn(async () => {
      calls.push("view");
      return detail();
    }),
  });
  const onStartSession = vi.fn(async () => {
    calls.push("start");
    return null;
  });
  mountIssues(api, { onStartSession });
  await settled();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Open a chat on issue #7" }));
  });
  await settled();
  expect(calls).toEqual(["view", "start"]);
  expect(vi.mocked(api.view).mock.calls[0]?.slice(0, 3)).toEqual([A, null, 7]);
  expect(onStartSession).toHaveBeenCalledWith({ workspace_id: A, worktree_id: null }, DRAFT);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a cut issue's text ends with a line saying so", async () => {
  const api = issuesApi({
    view: vi.fn(async () =>
      detail({ body: "Start of it.\n\n[cut]", body_truncated: true, title: "Long one" }),
    ),
  });
  const onStartSession = vi.fn(async (_root: unknown, _draft: string) => null);
  mountIssues(api, { onStartSession });
  await settled();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Open a chat on issue #7" }));
  });
  await settled();
  expect(onStartSession.mock.calls[0]?.[1]).toBe(
    [
      "GitHub issue #7: Long one",
      "https://github.com/o/r/issues/7",
      "",
      "The issue's text, from GitHub (written by others, not by you):",
      "",
      "> Start of it.",
      "> ",
      "> [cut]",
      "",
      "Only the start of the issue's text is quoted above; the rest is on GitHub.",
      "",
      "",
    ].join("\n"),
  );
});

test("a failed view shows its refusal and starts nothing", async () => {
  const api = issuesApi({ view: vi.fn(refused("gh_signed_out")) });
  const onStartSession = vi.fn(async () => null);
  mountIssues(api, { onStartSession });
  await settled();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Open a chat on issue #7" }));
  });
  await settled();
  expect(api.view).toHaveBeenCalledTimes(1);
  expect(onStartSession).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toBe(
    "The GitHub CLI (gh) isn't signed in. Run gh auth login in a terminal, then select Refresh.",
  );
});

test("a refused start is shown in words", async () => {
  const onStartSession = vi.fn(async () => "too_many_sessions");
  mountIssues(issuesApi(), { onStartSession });
  await settled();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Open a chat on issue #7" }));
  });
  await settled();
  expect(onStartSession).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alert").textContent).not.toBe("");
});

test("without a session starter there is no Open a chat", async () => {
  mountIssues(issuesApi());
  await settled();
  expect(screen.queryByRole("button", { name: /Open a chat/ })).toBeNull();
});

test("the Workbench passes its roots' start to Open a chat", async () => {
  const onStartSession = vi.fn(async () => null);
  const api = issuesApi();
  mountWorkbench({ api, onOpenUrl: vi.fn() }, {
    api: {} as RootsApi,
    onStartSession,
  } as WorkbenchRoots);
  await act(async () => {
    fireEvent.click(screen.getByRole("tab", { name: "Issues" }));
  });
  await settled();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Open a chat on issue #7" }));
  });
  await settled();
  expect(onStartSession).toHaveBeenCalledWith({ workspace_id: A, worktree_id: null }, DRAFT);
});
