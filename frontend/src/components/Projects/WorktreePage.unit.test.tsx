import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { ChecksApi } from "../../clients/code/checksApi";
import type { PreviewsApi } from "../../clients/code/previewsApi";
import type { ReviewApi, ReviewJson } from "../../clients/code/reviewApi";
import { type DecisionJson, type RootsApi, RootsApiError } from "../../clients/code/rootsApi";
import { primaryAction } from "../../state/primaryAction";
import type { ProjectRow } from "../../state/projects";
import { noteWorktree, resetRoots } from "../../state/sessionRoots";
import { type ProjectFacts, stage } from "../../state/stage";
import type { ReviewPulls } from "../Workbench/PullRequest";
import { WorktreePage, type WorktreePageProps } from "./WorktreePage";

const seen = vi.hoisted(() => ({
  review: [] as Record<string, unknown>[],
  checks: [] as Record<string, unknown>[],
  previews: [] as Record<string, unknown>[],
  pull: [] as Record<string, unknown>[],
}));

vi.mock("../Workbench/Review", () => ({
  Review: (props: Record<string, unknown>) => {
    seen.review.push(props);
    return <button type="button">review-inner</button>;
  },
}));
vi.mock("../Workbench/Checks", () => ({
  Checks: (props: Record<string, unknown>) => {
    seen.checks.push(props);
    return <p>checks-inner</p>;
  },
}));
vi.mock("../Workbench/Previews", () => ({
  Previews: (props: Record<string, unknown>) => {
    seen.previews.push(props);
    return <p>previews-inner</p>;
  },
}));
vi.mock("../Workbench/PullRequest", () => ({
  PullRequest: (props: Record<string, unknown>) => {
    seen.pull.push(props);
    return <p>pull-inner</p>;
  },
}));

const W = "00000000-0000-4000-8000-0000000000a1";
const T = "00000000-0000-4000-8000-0000000000b1";

beforeEach(() => {
  for (const list of Object.values(seen)) list.length = 0;
  noteWorktree({
    worktree_id: T,
    workspace_id: W,
    branch: "viki/fix-login",
    base_oid: "1".repeat(40),
    path: "C:/home/me/work/viki/fix-login",
    state: "ready",
    created_at: "2026-12-01T10:00:00Z",
    updated_at: "2026-12-01T10:00:00Z",
  });
});
afterEach(() => {
  cleanup();
  resetRoots();
  vi.restoreAllMocks();
});

const folder = (over: Partial<WorkspaceJson> = {}) =>
  ({
    workspace_id: W,
    kind: "code",
    name: "viki-agent",
    policy: "ordinary",
    policy_revision: 3,
    root: "C:/code/viki-agent",
    root_available: true,
    ...over,
  }) as WorkspaceJson;

const facts = (over: Partial<ProjectFacts> = {}): ProjectFacts => ({
  trusted: true,
  phase: "made",
  missing: false,
  merged: false,
  chats: { count: 0, waitingId: null, runningId: null },
  git: null,
  ...over,
});

const rowOf = (f: ProjectFacts = facts(), over: Partial<ProjectRow> = {}): ProjectRow => ({
  key: T,
  kind: "worktree",
  worktreeId: T,
  pendingId: null,
  workspaceId: W,
  name: "fix-login",
  branch: "viki/fix-login",
  purpose: "",
  pinned: false,
  card: null,
  origin: "ui",
  bot: false,
  facts: f,
  stage: stage(f),
  action: primaryAction(f),
  error: null,
  ...over,
});

const review = (over: Partial<ReviewJson> = {}): ReviewJson => ({
  workspace_id: W,
  worktree_id: T,
  branch: "viki/fix-login",
  head_oid: "1".repeat(40),
  in_progress: false,
  entries: [],
  truncated: false,
  remote: null,
  remote_state: "none",
  remote_oid: null,
  pull_request_url: null,
  integration: null,
  ...over,
});

const changes = (n: number): ReviewJson["entries"] =>
  Array.from({ length: n }, (_, i) => ({
    path: `src/f${i}.ts`,
    change: "modified" as const,
    kind: "text" as const,
  }));

const decision = (over: Partial<DecisionJson> = {}): DecisionJson => ({
  worktree_id: T,
  action: "remove",
  reason: "merged",
  idle_since: null,
  eligible_at: null,
  bytes: null,
  ...over,
});

function setup(
  over: Partial<WorktreePageProps> = {},
  answer: ReviewJson | Error = review(),
  without: readonly ("checks" | "previews" | "pulls")[] = [],
) {
  const reviewRead = vi.fn(() =>
    answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer),
  );
  const done = vi.fn(() => Promise.resolve(decision()));
  const props: WorktreePageProps = {
    row: rowOf(),
    folder: folder(),
    api: { done } as unknown as RootsApi,
    review: { api: { review: reviewRead } as unknown as ReviewApi, onOpenUrl: vi.fn() },
    checks: { api: {} as ChecksApi, canRun: true },
    previews: { api: {} as PreviewsApi, canRun: true },
    pulls: {} as ReviewPulls,
    chats: [],
    onBack: vi.fn(),
    onOpenChat: vi.fn(),
    ...over,
  };
  for (const key of without) delete props[key];
  const view = render(<WorktreePage {...props} />);
  return { props, done, reviewRead, ...view };
}

const settle = () => act(async () => {});
const click = (name: string | RegExp) => fireEvent.click(screen.getByRole("button", { name }));
const tab = (name: string) => fireEvent.click(screen.getByRole("tab", { name }));
const openMore = () => click("More");

describe("the header", () => {
  test("back, name, stage and the why line", async () => {
    const { props } = setup();
    await settle();
    expect(screen.getByRole("heading", { name: /fix-login/ })).toBeTruthy();
    expect(screen.getByText("Idle")).toBeTruthy();
    expect(screen.getByText("Nothing is running here.")).toBeTruthy();
    click("← viki-agent");
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  test("line 4 reads the worktree's review", async () => {
    const { reviewRead } = setup(
      {},
      review({
        entries: changes(2),
        integration: {
          target_branch: "main",
          target_oid: "2".repeat(40),
          merge_base: null,
          fast_forward: true,
          ahead: 3,
          behind: 0,
          commits: [],
          commits_truncated: false,
          paths: [],
          paths_truncated: false,
        },
      }),
    );
    await settle();
    expect(reviewRead).toHaveBeenCalledWith(W, T, expect.anything());
    expect(screen.getByText("viki/fix-login from main · 2 changed · ↑3")).toBeTruthy();
  });

  test("unreadable git says so, and Refresh reads again", async () => {
    const { reviewRead } = setup({}, new Error("boom"));
    await settle();
    expect(screen.getByText("Git status unknown.")).toBeTruthy();
    click("Refresh");
    await settle();
    expect(reviewRead).toHaveBeenCalledTimes(2);
  });

  test("a chat's reply that settles reads git again", async () => {
    const running = facts({ chats: { count: 1, waitingId: null, runningId: "s1" } });
    const { reviewRead, rerender, props } = setup({ row: rowOf(running) });
    await settle();
    rerender(
      <WorktreePage
        {...props}
        row={rowOf(facts({ chats: { count: 1, waitingId: null, runningId: null } }))}
      />,
    );
    await settle();
    expect(reviewRead).toHaveBeenCalledTimes(2);
  });

  test("an untrusted, missing or setting-up worktree reads no git and shows no tabs", async () => {
    for (const f of [
      facts({ trusted: false }),
      facts({ missing: true }),
      facts({ phase: "setting_up" }),
    ]) {
      const { reviewRead, unmount } = setup({ row: rowOf(f) });
      await settle();
      expect(reviewRead).not.toHaveBeenCalled();
      expect(screen.queryByRole("tab")).toBeNull();
      unmount();
    }
  });
});

describe("the main button", () => {
  test("changes that can be committed offer Commit…, which shows the Changes tab", async () => {
    setup({}, review({ entries: changes(1) }));
    await settle();
    tab("Previews");
    expect(screen.getByRole("tab", { name: "Changes" }).getAttribute("aria-selected")).toBe(
      "false",
    );
    click("Commit…");
    expect(screen.getByRole("tab", { name: "Changes" }).getAttribute("aria-selected")).toBe("true");
  });

  test("changes that cannot be committed here say Commit in chat and open a chat", async () => {
    const { props } = setup(
      {
        row: rowOf(facts({ chats: { count: 1, waitingId: null, runningId: null } })),
        chats: [{ id: "s1", title: "Fix login redirect" }],
      },
      review({ entries: changes(1), in_progress: true }),
    );
    await settle();
    click("Commit in chat");
    expect(props.onOpenChat).toHaveBeenCalledWith("s1");
  });

  test("nothing to commit and no chat says Start chat, which starts one here", async () => {
    const { props } = setup();
    await settle();
    click("Start chat");
    expect(props.onOpenChat).toHaveBeenCalledWith(null);
  });

  test("commits ahead with no remote say Integrate into the base and show the Changes tab", async () => {
    setup(
      {},
      review({
        integration: {
          target_branch: "main",
          target_oid: "2".repeat(40),
          merge_base: null,
          fast_forward: true,
          ahead: 1,
          behind: 0,
          commits: [],
          commits_truncated: false,
          paths: [],
          paths_truncated: false,
        },
      }),
    );
    await settle();
    expect(screen.getByRole("button", { name: "Integrate into main" })).toBeTruthy();
  });

  test("a waiting card says Answer in chat and opens that chat", async () => {
    const { props } = setup({
      row: rowOf(facts({ chats: { count: 2, waitingId: "s2", runningId: null } })),
      chats: [
        { id: "s1", title: "Other" },
        { id: "s2", title: "Fix login redirect" },
      ],
    });
    await settle();
    expect(screen.getByText("A card waits in a chat here.")).toBeTruthy();
    click("Answer in chat");
    expect(props.onOpenChat).toHaveBeenCalledWith("s2");
  });

  test("a running reply says Open chat and opens that chat", async () => {
    const { props } = setup({
      row: rowOf(facts({ chats: { count: 1, waitingId: null, runningId: "s1" } })),
      chats: [{ id: "s1", title: "Fix login redirect" }],
    });
    await settle();
    click("Open chat");
    expect(props.onOpenChat).toHaveBeenCalledWith("s1");
  });

  test("an untrusted project says Trust this project", async () => {
    const onTrust = vi.fn();
    setup({ row: rowOf(facts({ trusted: false })), onTrust });
    await settle();
    click("Trust this project");
    expect(onTrust).toHaveBeenCalledTimes(1);
  });

  test("a failed creation says Retry", async () => {
    const onRetry = vi.fn();
    setup({ row: rowOf(facts({ phase: "failed" }), { kind: "pending" }), onRetry });
    await settle();
    click("Retry");
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  test("setting up has no button", async () => {
    setup({ row: rowOf(facts({ phase: "setting_up" })) });
    await settle();
    expect(
      screen.queryByRole("button", { name: /Retry|Clean up|Open chat|Start chat/ }),
    ).toBeNull();
    expect(screen.getByText("Creating the worktree…")).toBeTruthy();
  });
});

describe("Clean up and Remove from list", () => {
  test("Clean up calls done and says what became of the tree", async () => {
    const onFinished = vi.fn();
    const { done } = setup({ row: rowOf(facts({ merged: true })), onFinished });
    await settle();
    click("Clean up");
    await settle();
    expect(done).toHaveBeenCalledWith(T);
    expect(screen.getByText("The worktree is removed.")).toBeTruthy();
    expect(onFinished).toHaveBeenCalledWith(decision());
  });

  test("an archived answer says its work is archived and its branch is kept", async () => {
    const { done } = setup({ row: rowOf(facts({ merged: true })) });
    done.mockResolvedValueOnce(decision({ action: "archive", reason: "not_merged" }));
    await settle();
    click("Clean up");
    await settle();
    expect(screen.getByText("Its work is archived and its branch is kept.")).toBeTruthy();
  });

  test("Remove from list on a missing folder calls done too", async () => {
    const { done } = setup({ row: rowOf(facts({ missing: true })) });
    await settle();
    click("Remove from list");
    await settle();
    expect(done).toHaveBeenCalledWith(T);
  });

  test("an answer that keeps the tree shows the kept reason's words", async () => {
    const onFinished = vi.fn();
    const { done } = setup({ row: rowOf(facts({ merged: true })), onFinished });
    done.mockResolvedValueOnce(decision({ action: "keep", reason: "pr_open" }));
    await settle();
    click("Clean up");
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("Its pull request is still open.");
    expect(onFinished).not.toHaveBeenCalled();
  });

  test("a refusal that carries a keep code shows that reason's words", async () => {
    const { done } = setup({ row: rowOf(facts({ merged: true })) });
    done.mockRejectedValueOnce(new RootsApiError("worktree_in_use"));
    await settle();
    click("Clean up");
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("A session, check or preview is using it.");
  });

  test("a failure with no known reason says it could not be done, and the button works again", async () => {
    const { done } = setup({ row: rowOf(facts({ merged: true })) });
    done.mockRejectedValueOnce(new RootsApiError("unavailable"));
    await settle();
    click("Clean up");
    await settle();
    expect(screen.getByRole("alert").textContent).toMatch(/could not/i);
    expect((screen.getByRole("button", { name: "Clean up" }) as HTMLButtonElement).disabled).toBe(
      false,
    );
  });

  test("the button is off while done runs", async () => {
    let resolve!: (value: DecisionJson) => void;
    const { done } = setup({ row: rowOf(facts({ merged: true })) });
    done.mockImplementationOnce(() => new Promise<DecisionJson>((r) => (resolve = r)));
    await settle();
    click("Clean up");
    const busy = screen.getByRole("button", { name: "Cleaning up…" }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    fireEvent.click(busy);
    expect(done).toHaveBeenCalledTimes(1);
    resolve(decision());
    await settle();
  });
});

describe("the tabs", () => {
  test("Changes is first and hands its worktree to Review", async () => {
    setup();
    await settle();
    const tabs = screen.getAllByRole("tab").map((tab) => tab.textContent);
    expect(tabs).toEqual(["Changes", "Checks", "Pull request", "Previews"]);
    expect(seen.review.at(-1)).toMatchObject({ initialWorktree: T, shown: true });
    expect(seen.review.at(-1)?.folder).toMatchObject({ workspace_id: W });
  });

  test("Checks and Previews get this worktree as initialWorktree", async () => {
    setup();
    await settle();
    tab("Checks");
    expect(screen.getByText("checks-inner")).toBeTruthy();
    expect(seen.checks.at(-1)).toMatchObject({ initialWorktree: T, canRun: true });
    tab("Previews");
    expect(screen.getByText("previews-inner")).toBeTruthy();
    expect(seen.previews.at(-1)).toMatchObject({ initialWorktree: T, canRun: true });
  });

  test("Pull request gets the worktree id and the workspace", async () => {
    setup();
    await settle();
    tab("Pull request");
    expect(screen.getByText("pull-inner")).toBeTruthy();
    expect(seen.pull.at(-1)).toMatchObject({ workspaceId: W, worktreeId: T, shown: true });
  });

  test("a tab whose service is absent is not offered", async () => {
    setup({}, review(), ["checks", "previews", "pulls"]);
    await settle();
    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Changes"]);
  });

  test("Review stays mounted but hidden and told it is not shown on another tab", async () => {
    setup();
    await settle();
    tab("Checks");
    expect(seen.review.at(-1)).toMatchObject({ shown: false });
    expect(screen.getByText("review-inner").closest("[hidden]")).not.toBeNull();
  });
});

describe("git waits while a chat's turn runs here", () => {
  const running = () => facts({ chats: { count: 1, waitingId: null, runningId: "s1" } });

  test("says so and turns off what is in Changes", async () => {
    setup({ row: rowOf(running()), chats: [{ id: "s1", title: "Fix login redirect" }] });
    await settle();
    expect(screen.getByText("A chat is working here. Wait until its turn ends.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "review-inner" }).matches(":disabled")).toBe(true);
  });

  test("says nothing and leaves Changes on otherwise", async () => {
    setup();
    await settle();
    expect(screen.queryByText("A chat is working here. Wait until its turn ends.")).toBeNull();
    expect(screen.getByRole("button", { name: "review-inner" }).matches(":disabled")).toBe(false);
  });
});

describe("chats", () => {
  test("lists the worktree's chats with their state, and New chat starts one here", async () => {
    const { props } = setup({
      row: rowOf(facts({ chats: { count: 2, waitingId: "s1", runningId: "s2" } })),
      chats: [
        { id: "s1", title: "Fix login redirect" },
        { id: "s2", title: "Write tests" },
      ],
    });
    await settle();
    const line = screen.getByText("Chats").closest("div") as HTMLElement;
    expect(within(line).getByRole("button", { name: "Fix login redirect (waiting)" })).toBeTruthy();
    expect(within(line).getByRole("button", { name: "Write tests (working)" })).toBeTruthy();
    fireEvent.click(within(line).getByRole("button", { name: "Write tests (working)" }));
    expect(props.onOpenChat).toHaveBeenCalledWith("s2");
    fireEvent.click(within(line).getByRole("button", { name: "New chat" }));
    expect(props.onOpenChat).toHaveBeenLastCalledWith(null);
  });
});

describe("⋯ More", () => {
  test("offers what the app provided, in order", async () => {
    setup({ onOpenTerminal: vi.fn(), onOpenInVsCode: vi.fn(), onRemove: vi.fn() });
    await settle();
    openMore();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Open terminal",
      "Open in VS Code",
      "Copy path",
      "Remove worktree…",
    ]);
  });

  test("an item the app did not provide is left out, Copy path stays", async () => {
    setup();
    await settle();
    openMore();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Copy path"]);
  });

  test("each item calls its own callback", async () => {
    const onOpenTerminal = vi.fn();
    const onOpenInVsCode = vi.fn();
    const onRemove = vi.fn();
    setup({ onOpenTerminal, onOpenInVsCode, onRemove });
    await settle();
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open terminal" }));
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open in VS Code" }));
    expect(onOpenInVsCode).toHaveBeenCalledTimes(1);
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Remove worktree…" }));
    expect(onRemove).toHaveBeenCalledTimes(1);
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
  });

  test("Copy path copies the worktree's folder", async () => {
    const writeText = vi.fn(() => Promise.resolve());
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    setup();
    await settle();
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Copy path" }));
    expect(writeText).toHaveBeenCalledWith("C:/home/me/work/viki/fix-login");
  });
});
