import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { ChecksApi } from "../../clients/code/checksApi";
import {
  PR_ACTION_REFUSALS,
  type PrActionsApi,
  PrActionsApiError,
} from "../../clients/code/prActionsApi";
import type { PreviewsApi } from "../../clients/code/previewsApi";
import type {
  PullCheckJson,
  PullCommentsJson,
  PullJson,
  PullsApi,
} from "../../clients/code/pullsApi";
import { PullsApiError } from "../../clients/code/pullsApi";
import { type PushJson, type ReviewApi, ReviewApiError } from "../../clients/code/reviewApi";
import { type DecisionJson, type RootsApi, RootsApiError } from "../../clients/code/rootsApi";
import {
  type HealthBaseJson,
  type HealthJson,
  type HealthWorktreeJson,
  SyncApiError,
  type UpdateJson,
} from "../../clients/code/syncApi";
import { en } from "../../i18n";
import { primaryAction } from "../../state/primaryAction";
import type { ProjectRow } from "../../state/projects";
import type { PrPull } from "../../state/pullFacts";
import { noteWorktree, resetRoots } from "../../state/sessionRoots";
import { type ProjectFacts, stage } from "../../state/stage";
import { GH_INSTALL_URL } from "../Workbench/Issues";
import { failuresDraft, pullDraft, type ReviewPulls } from "../Workbench/PullRequest";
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
// The draft builders and the words are the real ones; only the tab's component is stubbed.
vi.mock("../Workbench/PullRequest", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../Workbench/PullRequest")>()),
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
    root_physical_id: "1:2",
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

const OID = "1".repeat(40);
const PR_URL = "https://github.com/o/r/pull/41";
const NEW_OID = "3".repeat(40);
const LOCAL: HealthBaseJson = { name: "main", oid: "2".repeat(40), remote: null };
const REMOTE: HealthBaseJson = { name: "origin/main", oid: "2".repeat(40), remote: "origin" };
const READY = { name: "origin", state: "ready", ahead: null, behind: null } as const;

const healthRow = (over: Partial<HealthWorktreeJson> = {}): HealthWorktreeJson => ({
  worktree_id: T,
  branch: "viki/fix-login",
  head_oid: OID,
  changes: 0,
  truncated: false,
  conflicts: 0,
  operation: null,
  base_ahead: 0,
  base_behind: 0,
  remote: { name: null, state: "none", ahead: null, behind: null },
  ...over,
});

const healthOf = (
  row: HealthWorktreeJson = healthRow(),
  base: HealthBaseJson | null = LOCAL,
): HealthJson => ({ workspace_id: W, base, main: null, worktrees: [row] });

const updated = (over: Partial<UpdateJson> = {}): UpdateJson => ({
  outcome: "merged",
  head_oid: NEW_OID,
  fetched: true,
  source: "origin/main",
  ...over,
});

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
  answer: HealthJson | Error = healthOf(),
  without: readonly ("checks" | "previews" | "pulls" | "sync" | "prActions")[] = [],
) {
  const health = vi.fn(() =>
    answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer),
  );
  const update = vi.fn(() => Promise.resolve(updated()));
  const abort = vi.fn(() => Promise.resolve({ outcome: "aborted" as const, head_oid: OID }));
  const push = vi.fn(() => Promise.resolve({ outcome: "pushed", remote_oid: NEW_OID } as PushJson));
  const done = vi.fn(() => Promise.resolve(decision()));
  const create = vi.fn(() =>
    Promise.resolve({ outcome: "created", number: 41, url: PR_URL } as const),
  );
  const ready = vi.fn(() => Promise.resolve({ outcome: "ready", number: 41 } as const));
  const merge = vi.fn(() =>
    Promise.resolve({ outcome: "merged", number: 41, cleanup: decision() } as const),
  );
  const props: WorktreePageProps = {
    row: rowOf(),
    folder: folder(),
    api: { done } as unknown as RootsApi,
    review: { api: { push } as unknown as ReviewApi, onOpenUrl: vi.fn() },
    sync: { health, update, abort },
    onGitChanged: vi.fn(),
    onPrChanged: vi.fn(),
    prActions: { create, ready, merge } as PrActionsApi,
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
  // Opening asks for the project's pull requests; a test that is not about that starts from none.
  if (over.onPrChanged === undefined) (props.onPrChanged as ReturnType<typeof vi.fn>).mockClear();
  return { props, done, health, update, abort, push, create, ready, merge, ...view };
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
    click("← viki-agent");
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });

  test("line 4 reads the worktree's health", async () => {
    const { health } = setup(
      {},
      healthOf(healthRow({ changes: 2, base_ahead: 3, base_behind: 1 }), REMOTE),
    );
    await settle();
    expect(health).toHaveBeenCalledWith(W, T, expect.anything());
    expect(
      screen.getByText("viki/fix-login from main · 2 changed · ↑3 ↓1 origin/main"),
    ).toBeTruthy();
  });

  test("unreadable git says so, and Refresh reads again", async () => {
    const { health } = setup({}, new Error("boom"));
    await settle();
    expect(screen.getByText("Git status unknown.")).toBeTruthy();
    click("Refresh");
    await settle();
    expect(health).toHaveBeenCalledTimes(2);
  });

  test("an older server's answer reads as unknown, not as an error", async () => {
    setup({}, new SyncApiError("not_found") as unknown as Error);
    await settle();
    expect(screen.getByText("Git status unknown.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("without a sync api no git is read and only the branch shows", async () => {
    setup({}, healthOf(), ["sync"]);
    await settle();
    expect(screen.getByText("viki/fix-login")).toBeTruthy();
    expect(screen.queryByText("Git status unknown.")).toBeNull();
  });

  test("a chat's reply that settles reads git again", async () => {
    const running = facts({ chats: { count: 1, waitingId: null, runningId: "s1" } });
    const { health, rerender, props } = setup({ row: rowOf(running) });
    await settle();
    rerender(
      <WorktreePage
        {...props}
        row={rowOf(facts({ chats: { count: 1, waitingId: null, runningId: null } }))}
      />,
    );
    await settle();
    expect(health).toHaveBeenCalledTimes(2);
  });

  test("an untrusted, missing or setting-up worktree reads no git and shows no tabs", async () => {
    for (const f of [
      facts({ trusted: false }),
      facts({ missing: true }),
      facts({ phase: "setting_up" }),
    ]) {
      const { health, unmount } = setup({ row: rowOf(f) });
      await settle();
      expect(health).not.toHaveBeenCalled();
      expect(screen.queryByRole("tab")).toBeNull();
      unmount();
    }
  });
});

describe("the main button", () => {
  test("changes that can be committed offer Commit…, which shows the Changes tab", async () => {
    setup({}, healthOf(healthRow({ changes: 1 })));
    await settle();
    tab("Previews");
    expect(screen.getByRole("tablist", { name: "Worktree sections" })).toBeTruthy();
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
      healthOf(healthRow({ changes: 1, truncated: true })),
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

  test("commits ahead of a local base say Integrate into the base", async () => {
    setup({}, healthOf(healthRow({ base_ahead: 1 }), LOCAL));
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
  const dialog = () => screen.getByRole("alertdialog");
  const inDialog = (name: string) =>
    fireEvent.click(within(dialog()).getByRole("button", { name }));
  const cleanUp = () => {
    click("Clean up");
    inDialog("Clean up");
  };

  test("Clean up asks first, naming the worktree, its branch and the ignored files", async () => {
    const { done } = setup({ row: rowOf(facts({ merged: true })) });
    await settle();
    click("Clean up");
    expect(done).not.toHaveBeenCalled();
    expect(dialog().getAttribute("aria-label")).toBe("Clean up fix-login?");
    expect(dialog().textContent).toContain(
      "Whether its work is merged has not been checked. This deletes the worktree's folder, including git-ignored files such as .env and build output. Its scratch folder, if it has one, is deleted too and is never archived. If it proves merged and has no uncommitted changes, VIKI Agent tries to delete the local branch viki/fix-login. Otherwise it archives the work and keeps the branch.",
    );
    expect(document.activeElement).toBe(within(dialog()).getByRole("button", { name: "Cancel" }));
    inDialog("Cancel");
    await settle();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(done).not.toHaveBeenCalled();
  });

  test("Clean up calls done and says what became of the tree", async () => {
    const onFinished = vi.fn();
    const { done } = setup({ row: rowOf(facts({ merged: true })), onFinished });
    await settle();
    cleanUp();
    await settle();
    expect(done).toHaveBeenCalledWith(T);
    expect(
      screen.getByText(
        "The worktree and its ignored files are removed. Its scratch folder, if it had one, is deleted too, unless a program still had it open.",
      ),
    ).toBeTruthy();
    expect(onFinished).toHaveBeenCalledWith(decision());
  });

  test("an archived answer says its work is archived, its branch is kept and ignored files went", async () => {
    const { done } = setup({ row: rowOf(facts({ merged: true })) });
    done.mockResolvedValueOnce(decision({ action: "archive", reason: "not_merged" }));
    await settle();
    cleanUp();
    await settle();
    expect(
      screen.getByText(
        "Its work is archived and its branch is kept. Ignored files were deleted, and so was its scratch folder, if it had one, unless a program still had it open.",
      ),
    ).toBeTruthy();
  });

  test("a protected folder inside the tree keeps it, in words that say how to go on", async () => {
    const { done } = setup({ row: rowOf(facts({ merged: true })) });
    done.mockResolvedValueOnce(decision({ action: "keep", reason: "protected_inside" }));
    await settle();
    cleanUp();
    await settle();
    expect(screen.getByRole("alert").textContent).toBe(
      "Kept the worktree: a protected folder, such as a vault, is inside it. Move that folder out of the worktree, then try again.",
    );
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
    cleanUp();
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("Its pull request is still open.");
    expect(onFinished).not.toHaveBeenCalled();
  });

  test("a refusal that carries a keep code shows that reason's words", async () => {
    const { done } = setup({ row: rowOf(facts({ merged: true })) });
    done.mockRejectedValueOnce(new RootsApiError("worktree_in_use"));
    await settle();
    cleanUp();
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("A session, check or preview is using it.");
  });

  test("changed Git settings say where to confirm them", async () => {
    const { done } = setup({ row: rowOf(facts({ merged: true })) });
    done.mockRejectedValueOnce(new RootsApiError("git_settings_changed"));
    await settle();
    cleanUp();
    await settle();
    expect(screen.getByRole("alert").textContent).toBe(
      en["worktrees.refusal.git_settings_changed"],
    );
  });

  test("a Clean up whose answer never came says so and reads the list again", async () => {
    const worktrees = vi.fn(async () => ({ worktrees: [], truncated: false }));
    const done = vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError"));
    const roots = vi.fn(async () => ({ roots: [], truncated: false }));
    setup({
      row: rowOf(facts({ merged: true })),
      api: { done, roots, worktrees } as unknown as RootsApi,
    });
    await settle();
    cleanUp();
    await settle();
    expect(screen.getByRole("alert").textContent).toBe(
      "The answer did not arrive. The worktree may already be removed or archived; the list shows what is there now.",
    );
    expect(worktrees).toHaveBeenCalledTimes(1);
  });

  test("a failure with no known reason says it could not be done, and the button works again", async () => {
    const { done } = setup({ row: rowOf(facts({ merged: true })) });
    done.mockRejectedValueOnce(new RootsApiError("unavailable"));
    await settle();
    cleanUp();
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
    cleanUp();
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
    setup({}, healthOf(), ["checks", "previews", "pulls"]);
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
    setup({ onOpenTerminal: vi.fn(), onRemove: vi.fn() });
    await settle();
    openMore();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Open terminal",
      "Copy path",
      "Update from base",
      "Remove worktree…",
    ]);
  });

  test("an item the app did not provide is left out, Copy path stays", async () => {
    setup({}, healthOf(), ["sync"]);
    await settle();
    openMore();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Copy path"]);
  });

  test("each item calls its own callback", async () => {
    const onOpenTerminal = vi.fn();
    const onRemove = vi.fn();
    setup({ onOpenTerminal, onRemove });
    await settle();
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Open terminal" }));
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
    openMore();
    expect(screen.queryByRole("menuitem", { name: "Open in VS Code" })).toBeNull();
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

const chat1 = { id: "s1", title: "Fix login redirect" };
const idleChat = () => facts({ chats: { count: 1, waitingId: null, runningId: null } });
const alertText = () => screen.getByRole("alert").textContent;
const statusText = (words: string) => screen.getByText(words);

describe("Fix conflicts in chat", () => {
  const stopped = healthOf(healthRow({ conflicts: 2, operation: "merge" }));

  test("a stopped merge needs you, says why, and the button opens the worktree's chat with the details", async () => {
    const onFixConflicts = vi.fn();
    setup({ row: rowOf(idleChat()), chats: [chat1], onFixConflicts }, stopped);
    await settle();
    expect(screen.getByText("Needs you")).toBeTruthy();
    expect(screen.getByText("A merge stopped with 2 conflicts.")).toBeTruthy();
    click("Fix conflicts in chat");
    expect(onFixConflicts).toHaveBeenCalledWith({
      sessionId: "s1",
      conflicts: 2,
      operation: "merge",
    });
  });

  test("with no chat here it asks for a new one", async () => {
    const onFixConflicts = vi.fn();
    setup({ onFixConflicts }, stopped);
    await settle();
    click("Fix conflicts in chat");
    expect(onFixConflicts).toHaveBeenCalledWith({
      sessionId: null,
      conflicts: 2,
      operation: "merge",
    });
  });

  test("without onFixConflicts it opens the chat as Open chat does", async () => {
    const { props } = setup({ row: rowOf(idleChat()), chats: [chat1] }, stopped);
    await settle();
    click("Fix conflicts in chat");
    expect(props.onOpenChat).toHaveBeenCalledWith("s1");
  });

  test("a rebase in progress says so", async () => {
    setup({}, healthOf(healthRow({ operation: "rebase" })));
    await settle();
    expect(screen.getByText("A rebase is in progress.")).toBeTruthy();
  });
});

describe("the main button runs the git action", () => {
  const behindBase = healthOf(healthRow({ base_ahead: 1, base_behind: 2 }), LOCAL);
  const withRemote = (ahead: number, behind: number) =>
    healthOf(healthRow({ base_ahead: ahead, remote: { ...READY, ahead, behind } }), REMOTE);
  const body = { policy_revision: 3, root_physical_id: "1:2", head_oid: OID };

  test("Update from base merges the base, says so, reads again and tells the app", async () => {
    const { update, health, props } = setup({}, behindBase);
    update.mockResolvedValueOnce(updated({ source: "main" }));
    await settle();
    click("Update from base");
    await settle();
    expect(update).toHaveBeenCalledWith(T, { ...body, source: "base" });
    expect(statusText("Updated from main.")).toBeTruthy();
    expect(health).toHaveBeenCalledTimes(2);
    expect(props.onGitChanged).toHaveBeenCalledWith(W);
  });

  test("an offline fetch says the last fetched base was used", async () => {
    const { update } = setup({}, behindBase);
    update.mockResolvedValueOnce(updated({ fetched: false, source: "main" }));
    await settle();
    click("Update from base");
    await settle();
    expect(
      statusText("Updated from the last fetched main. The remote could not be read."),
    ).toBeTruthy();
  });

  test("up to date says so", async () => {
    const { update } = setup({}, behindBase);
    update.mockResolvedValueOnce(updated({ outcome: "up_to_date", head_oid: OID }));
    await settle();
    click("Update from base");
    await settle();
    expect(statusText("Already up to date.")).toBeTruthy();
  });

  test("up to date with a remote that could not be read says so", async () => {
    const { update } = setup({}, behindBase);
    update.mockResolvedValueOnce(
      updated({ outcome: "up_to_date", head_oid: OID, fetched: false, source: "main" }),
    );
    await settle();
    click("Update from base");
    await settle();
    expect(
      statusText("Already up to date with the last fetched main. The remote could not be read."),
    ).toBeTruthy();
  });

  test("a Pull from the last fetched copy says so", async () => {
    const { update } = setup({}, withRemote(0, 2));
    update.mockResolvedValueOnce(updated({ fetched: false, source: "origin/viki/fix-login" }));
    await settle();
    click("Pull");
    await settle();
    expect(
      statusText(
        "Pulled from the last fetched origin/viki/fix-login. The remote could not be read.",
      ),
    ).toBeTruthy();
  });

  test("a conflict says how many and points to a chat", async () => {
    const { update } = setup({}, behindBase);
    update.mockResolvedValueOnce(updated({ outcome: "conflict", conflicts: 2 }));
    await settle();
    click("Update from base");
    await settle();
    expect(statusText("The merge stopped with 2 conflicts. Fix them in a chat.")).toBeTruthy();
  });

  test("one conflict reads in the singular", async () => {
    const { update } = setup({}, behindBase);
    update.mockResolvedValueOnce(updated({ outcome: "conflict", conflicts: 1 }));
    await settle();
    click("Update from base");
    await settle();
    expect(statusText("The merge stopped with 1 conflict. Fix it in a chat.")).toBeTruthy();
  });

  test("Pull merges the branch's own remote copy", async () => {
    const { update } = setup({}, withRemote(0, 2));
    update.mockResolvedValueOnce(updated({ source: "origin/viki/fix-login" }));
    await settle();
    click("Pull");
    await settle();
    expect(update).toHaveBeenCalledWith(T, { ...body, source: "remote" });
    expect(statusText("Pulled from origin/viki/fix-login.")).toBeTruthy();
  });

  test("Sync pulls, then pushes the pulled head", async () => {
    const { update, push } = setup({}, withRemote(1, 1));
    update.mockResolvedValueOnce(updated({ source: "origin/viki/fix-login" }));
    await settle();
    click("Sync");
    await settle();
    expect(update).toHaveBeenCalledWith(T, { ...body, source: "remote" });
    expect(push).toHaveBeenCalledWith(W, {
      policy_revision: 3,
      root_physical_id: "1:2",
      remote: "origin",
      branch: "viki/fix-login",
      head_oid: NEW_OID,
    });
    expect(statusText("Synced with origin/viki/fix-login.")).toBeTruthy();
  });

  test("Sync that meets a conflict does not push", async () => {
    const { update, push } = setup({}, withRemote(1, 1));
    update.mockResolvedValueOnce(updated({ outcome: "conflict", conflicts: 3 }));
    await settle();
    click("Sync");
    await settle();
    expect(push).not.toHaveBeenCalled();
    expect(statusText("The merge stopped with 3 conflicts. Fix them in a chat.")).toBeTruthy();
  });

  test("Push {n} commits pushes the head and counts them", async () => {
    const { push, update } = setup({}, withRemote(2, 0));
    await settle();
    click("Push 2 commits");
    await settle();
    expect(update).not.toHaveBeenCalled();
    expect(push).toHaveBeenCalledWith(W, {
      policy_revision: 3,
      root_physical_id: "1:2",
      remote: "origin",
      branch: "viki/fix-login",
      head_oid: OID,
    });
    expect(statusText("Pushed 2 commits.")).toBeTruthy();
  });

  test("one commit reads in the singular", async () => {
    setup({}, withRemote(1, 0));
    await settle();
    click("Push 1 commit");
    await settle();
    expect(statusText("Pushed 1 commit.")).toBeTruthy();
  });

  test("a refusal says its own words, and the page reads again", async () => {
    const { update, health, props } = setup({}, behindBase);
    update.mockRejectedValueOnce(new SyncApiError("dirty_worktree"));
    await settle();
    click("Update from base");
    await settle();
    expect(alertText()).toBe("Commit or discard this worktree's changes first.");
    expect(health).toHaveBeenCalledTimes(2);
    expect(props.onGitChanged).toHaveBeenCalledWith(W);
  });

  test.each([
    ["git_failed", "Git could not do this. Try again later."],
    ["checkout_busy", "A chat is working in this folder. Try again once it stops."],
    ["something_new", "That did not work. Nothing changed. Try again."],
  ])("the refusal %s reads as its closest words", async (code, words) => {
    const { update } = setup({}, behindBase);
    update.mockRejectedValueOnce(new SyncApiError(code));
    await settle();
    click("Update from base");
    await settle();
    expect(alertText()).toBe(words);
  });

  test("Sync whose push is refused after the pull says the pull worked and the push did not", async () => {
    const { update, push } = setup({}, withRemote(1, 1));
    update.mockResolvedValueOnce(updated({ source: "origin/viki/fix-login" }));
    push.mockRejectedValueOnce(new ReviewApiError("push_rejected"));
    await settle();
    click("Sync");
    await settle();
    expect(alertText()).toBe(
      "Pulled from origin/viki/fix-login. The push did not go through: Git, a hook or the remote refused the push. Run git push in a terminal to see why.",
    );
  });

  test.each([
    ["a lost connection", new TypeError("Failed to fetch")],
    ["an unreadable answer", new SyncApiError("unavailable")],
  ])(
    "Update from base with %s says the result is unknown and reads again",
    async (_name, error) => {
      const { update, health } = setup({}, behindBase);
      update.mockRejectedValueOnce(error);
      await settle();
      click("Update from base");
      await settle();
      expect(alertText()).toBe(en["projects.sync.no_answer"]);
      expect(alertText()).not.toContain("Nothing changed");
      expect(health).toHaveBeenCalledTimes(2);
    },
  );

  test("Sync whose push got no answer says the pull worked and the push is unknown", async () => {
    const { update, push } = setup({}, withRemote(1, 1));
    update.mockResolvedValueOnce(updated({ source: "origin/viki/fix-login" }));
    push.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await settle();
    click("Sync");
    await settle();
    expect(alertText()).toBe(`Pulled from origin/viki/fix-login. ${en["projects.sync.no_answer"]}`);
  });

  test("Push alone that is refused says only the refusal", async () => {
    const { push } = setup({}, withRemote(2, 0));
    push.mockRejectedValueOnce(new ReviewApiError("push_failed"));
    await settle();
    click("Push 2 commits");
    await settle();
    expect(alertText()).toBe("Couldn't connect to the remote.");
  });

  test.each([
    [
      "push_rejected",
      "Git, a hook or the remote refused the push. Run git push in a terminal to see why.",
    ],
    ["push_failed", "Couldn't connect to the remote."],
    ["stale_review", "This changed since you reviewed it. Review it again."],
    ["in_progress", "An operation such as a merge is in progress."],
    ["detached_head", "No branch is checked out."],
    ["identity_missing", "Git has no name and email address set."],
    ["no_remote", "There's no remote."],
    ["remote_unsupported", "VIKI can't push to this remote."],
    ["overloaded", "Busy right now. Wait a moment, then try again."],
  ])("the push refusal %s reads in the server's words", async (code, words) => {
    const { push } = setup({}, withRemote(2, 0));
    push.mockRejectedValueOnce(new ReviewApiError(code));
    await settle();
    click("Push 2 commits");
    await settle();
    expect(alertText()).toBe(words);
  });

  test("the button is off while the action runs and a second press does nothing", async () => {
    let resolve!: (value: UpdateJson) => void;
    const { update } = setup({}, behindBase);
    update.mockImplementationOnce(() => new Promise<UpdateJson>((r) => (resolve = r)));
    await settle();
    click("Update from base");
    const busy = screen.getByRole("button", { name: "Working…" }) as HTMLButtonElement;
    expect(busy.disabled).toBe(true);
    fireEvent.click(busy);
    expect(update).toHaveBeenCalledTimes(1);
    resolve(updated());
    await settle();
  });

  test("a folder without its identity cannot run a git action", async () => {
    const bare = folder();
    delete bare.root_physical_id;
    setup({ folder: bare }, behindBase);
    await settle();
    expect(
      (screen.getByRole("button", { name: "Update from base" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe("⋯ More: Update from base and Abort merge", () => {
  const body = { policy_revision: 3, root_physical_id: "1:2", head_oid: OID };

  // A browser never focuses inside an `inert` subtree and jsdom does: the open card's focus trap
  // and the inert page would hand focus back and forth until the stack is gone.
  beforeEach(() => {
    const focus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
      this: HTMLElement,
      ...args: Parameters<HTMLElement["focus"]>
    ) {
      if (!this.closest("[inert]")) focus.apply(this, args);
    });
  });

  test("Update from base is offered with a sync api and runs the update", async () => {
    const { update } = setup();
    await settle();
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Update from base" }));
    await settle();
    expect(update).toHaveBeenCalledWith(T, { ...body, source: "base" });
    expect(statusText("Updated from origin/main.")).toBeTruthy();
  });

  test("neither item is offered without a sync api", async () => {
    setup({}, healthOf(healthRow({ operation: "merge", conflicts: 1 })), ["sync"]);
    await settle();
    openMore();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Copy path"]);
  });

  test("Abort merge shows only while the operation is a merge, and Update from base waits for it", async () => {
    setup({}, healthOf(healthRow({ operation: "merge", conflicts: 1 })));
    await settle();
    openMore();
    expect(screen.getByRole("menuitem", { name: "Abort merge…" })).toBeTruthy();
    expect(
      screen.getByRole("menuitem", { name: "Update from base" }).getAttribute("aria-disabled"),
    ).toBe("true");
  });

  test.each([
    ["a rebase", "rebase" as const],
    ["no operation", null],
  ])("%s offers no Abort merge", async (_name, operation) => {
    setup({}, healthOf(healthRow({ operation })));
    await settle();
    openMore();
    expect(screen.queryByRole("menuitem", { name: "Abort merge…" })).toBeNull();
  });

  test("Abort merge asks first; Cancel leaves everything as it was", async () => {
    const { abort } = setup({}, healthOf(healthRow({ operation: "merge", conflicts: 1 })));
    await settle();
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Abort merge…" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain(
      "This stops the merge and returns the worktree to how it was before.",
    );
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(abort).not.toHaveBeenCalled();
  });

  test("a reply that starts closes the Abort merge card", async () => {
    const { props, rerender } = setup(
      {},
      healthOf(healthRow({ operation: "merge", conflicts: 1 })),
    );
    await settle();
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Abort merge…" }));
    expect(screen.getByRole("alertdialog")).toBeTruthy();
    const running = facts({ chats: { count: 1, waitingId: null, runningId: "s1" } });
    rerender(<WorktreePage {...props} row={rowOf(running)} />);
    await settle();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  test("confirming aborts, says so, reads again and tells the app", async () => {
    const { abort, health, props } = setup(
      {},
      healthOf(healthRow({ operation: "merge", conflicts: 1 })),
    );
    await settle();
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Abort merge…" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Abort merge" }),
    );
    await settle();
    expect(abort).toHaveBeenCalledWith(T, body);
    expect(statusText("The merge was aborted.")).toBeTruthy();
    expect(health).toHaveBeenCalledTimes(2);
    expect(props.onGitChanged).toHaveBeenCalledWith(W);
  });

  test("a refused abort says its words", async () => {
    const { abort } = setup({}, healthOf(healthRow({ operation: "merge", conflicts: 1 })));
    abort.mockRejectedValueOnce(new SyncApiError("abort_failed"));
    await settle();
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Abort merge…" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Abort merge" }),
    );
    await settle();
    expect(alertText()).toBe("The merge could not be aborted.");
  });
});

describe("git actions wait while a chat's turn runs here", () => {
  const runningRow = () => rowOf(facts({ chats: { count: 1, waitingId: null, runningId: "s1" } }));

  test("Update from base is off in the menu", async () => {
    const { update } = setup({ row: runningRow(), chats: [chat1] });
    await settle();
    openMore();
    const item = screen.getByRole("menuitem", { name: "Update from base" });
    expect(item.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(item);
    expect(update).not.toHaveBeenCalled();
  });

  test("Fix conflicts in chat still opens the chat", async () => {
    const onFixConflicts = vi.fn();
    setup(
      { row: runningRow(), chats: [chat1], onFixConflicts },
      healthOf(healthRow({ conflicts: 1, operation: "merge" })),
    );
    await settle();
    click("Fix conflicts in chat");
    expect(onFixConflicts).toHaveBeenCalledWith({
      sessionId: "s1",
      conflicts: 1,
      operation: "merge",
    });
  });
});

describe("a Bot's copy", () => {
  test("shows its health but offers no git action", async () => {
    setup(
      { row: rowOf(facts(), { bot: true }) },
      healthOf(healthRow({ changes: 1, base_ahead: 1, base_behind: 2 }), REMOTE),
    );
    await settle();
    expect(
      screen.getByText("viki/fix-login from main · 1 changed · ↑1 ↓2 origin/main"),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Update from base|Pull|Sync|Push/ })).toBeNull();
    openMore();
    expect(screen.queryByRole("menuitem", { name: /Update from base|Abort merge/ })).toBeNull();
  });
});

const PR_HEAD = "4".repeat(40);
const COMPARE = "https://github.com/o/r/compare/main...viki/fix-login?quick_pull=1";
const TITLE = "Fix login redirect";
const RUN = "https://github.com/o/r/actions/runs/5/job/6";
const SENT_WORDS = "The review is in the chat's message box. Nothing is sent until you send it.";

const prPull = (over: Partial<PrPull> = {}): PrPull => ({
  number: 41,
  state: "open",
  draft: false,
  headMatches: true,
  headOid: PR_HEAD,
  title: "Fix login",
  base: "main",
  checks: "passed",
  review: "approved",
  mergeable: "yes",
  mergeState: "clean",
  url: PR_URL,
  ...over,
});
const prFactsOf = (pull: PrPull | null, over: Partial<ProjectFacts> = {}): ProjectFacts =>
  facts({ branch: "viki/fix-login", title: TITLE, pr: { read: "ok", pull }, ...over });
const ghFacts = (read: "gh_missing" | "gh_signed_out"): ProjectFacts =>
  facts({ branch: "viki/fix-login", title: TITLE, pr: { read, compareUrl: COMPARE } });

/** Pushed with nothing new: an open pull request decides the button. */
const SYNCED = healthOf(healthRow({ remote: { ...READY, ahead: 0, behind: 0 } }), REMOTE);
/** A branch with commits and no copy on the remote: Publish. */
const UNPUBLISHED = healthOf(healthRow({ base_ahead: 1, remote: READY }), REMOTE);
/** A pushed branch with commits and no pull request: Open draft PR. */
const PUSHED = healthOf(
  healthRow({ base_ahead: 1, remote: { ...READY, ahead: 0, behind: 0 } }),
  REMOTE,
);
const body = { policy_revision: 3, root_physical_id: "1:2" };
const dialog = () => screen.getByRole("alertdialog");
const inDialog = (name: string) => fireEvent.click(within(dialog()).getByRole("button", { name }));

describe("pull request actions", () => {
  // A browser never focuses inside an `inert` subtree and jsdom does (as in the More menu tests).
  beforeEach(() => {
    const focus = HTMLElement.prototype.focus;
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
      this: HTMLElement,
      ...args: Parameters<HTMLElement["focus"]>
    ) {
      if (!this.closest("[inert]")) focus.apply(this, args);
    });
  });

  describe("Publish draft PR", () => {
    const publish = () => setup({ row: rowOf(prFactsOf(null)) }, UNPUBLISHED);
    const CONFIRM = `Push viki/fix-login and open a draft pull request into main on GitHub, titled "${TITLE}"? Anyone who can see the repository can see it.`;

    test("asks first in the amendment's words, and Cancel does nothing", async () => {
      const { push, create } = publish();
      await settle();
      click("Publish draft PR");
      expect(dialog().textContent).toContain(CONFIRM);
      inDialog("Cancel");
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(push).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    });

    test("confirming pushes, then creates, then tells the app", async () => {
      const order: string[] = [];
      const { push, create, health, props } = publish();
      push.mockImplementation(async () => {
        order.push("push");
        return { outcome: "pushed", remote_oid: OID } as PushJson;
      });
      create.mockImplementation(async () => {
        order.push("create");
        return { outcome: "created", number: 41, url: PR_URL } as const;
      });
      await settle();
      click("Publish draft PR");
      inDialog("Publish draft PR");
      await settle();
      expect(order).toEqual(["push", "create"]);
      expect(push).toHaveBeenCalledWith(W, {
        ...body,
        remote: "origin",
        branch: "viki/fix-login",
        head_oid: OID,
      });
      expect(create).toHaveBeenCalledWith(T, {
        ...body,
        head_oid: OID,
        title: TITLE,
        base: "main",
      });
      expect(statusText("Draft pull request #41 is open on GitHub.")).toBeTruthy();
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(health).toHaveBeenCalledTimes(2);
      expect(props.onGitChanged).toHaveBeenCalledWith(W);
      expect(props.onPrChanged).toHaveBeenCalledWith(W);
    });

    test.each([TITLE, 'Fix "login" redirect, v2 (wip)'])(
      "the title in the confirm is the title sent: %s",
      async (title) => {
        const { create } = setup({ row: rowOf(prFactsOf(null, { title })) }, UNPUBLISHED);
        await settle();
        click("Publish draft PR");
        expect(dialog().textContent).toContain(`titled "${title}"?`);
        inDialog("Publish draft PR");
        await settle();
        expect(create).toHaveBeenCalledTimes(1);
        expect((create.mock.calls[0] as unknown[])[1]).toMatchObject({ title });
      },
    );

    test("a refused create names no pull request to open, since there is none", async () => {
      const { create } = publish();
      create.mockRejectedValueOnce(new PrActionsApiError("create_refused"));
      await settle();
      click("Publish draft PR");
      inDialog("Publish draft PR");
      await settle();
      expect(alertText()).toContain("The draft pull request wasn't opened.");
      expect(alertText()).toContain("The branch is on GitHub");
    });

    test("the title stays the one shown even when the row's title changes under the card", async () => {
      const { create, props, rerender } = publish();
      await settle();
      click("Publish draft PR");
      rerender(<WorktreePage {...props} row={rowOf(prFactsOf(null, { title: "Another" }))} />);
      inDialog("Publish draft PR");
      await settle();
      expect((create.mock.calls[0] as unknown[])[1]).toMatchObject({ title: TITLE });
    });

    test("the base stays the one shown even when the row's base changes under the card", async () => {
      const { create, props, rerender } = publish();
      await settle();
      click("Publish draft PR");
      expect(dialog().textContent).toContain("into main on GitHub");
      const moved = { name: "origin/develop", oid: "2".repeat(40), remote: "origin" } as const;
      const health = vi.fn(() =>
        Promise.resolve(healthOf(healthRow({ base_ahead: 1, remote: READY }), moved)),
      );
      rerender(<WorktreePage {...props} sync={{ ...props.sync, health } as never} />);
      await settle();
      inDialog("Publish draft PR");
      await settle();
      expect(health).toHaveBeenCalled();
      const sent = (create.mock.calls[0] as unknown[])[1] as { base: string };
      expect(sent.base).toBe("main");
    });

    const BRANCH_CHANGED =
      "This worktree is on another branch now. Review it again before you publish.";
    test("another branch checked out since the card opened: no push, no pull request, and why", async () => {
      const { push, create, props, rerender } = publish();
      await settle();
      click("Publish draft PR");
      const moved = healthOf(
        healthRow({ branch: "viki/other", base_ahead: 1, remote: READY }),
        REMOTE,
      );
      const health = vi.fn(() => Promise.resolve(moved));
      rerender(<WorktreePage {...props} sync={{ ...props.sync, health } as never} />);
      await settle();
      inDialog("Publish draft PR");
      await settle();
      expect(health).toHaveBeenCalled();
      expect(push).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(alertText()).toBe(BRANCH_CHANGED);
      expect(screen.queryByRole("alertdialog")).toBeNull();
    });

    test("health that became unknown since the card opened refuses the same way", async () => {
      const { push, create, props, rerender } = publish();
      await settle();
      click("Publish draft PR");
      const health = vi.fn(() => Promise.reject(new Error("down")));
      rerender(<WorktreePage {...props} sync={{ ...props.sync, health } as never} />);
      await settle();
      inDialog("Publish draft PR");
      await settle();
      expect(push).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
      expect(alertText()).toBe(BRANCH_CHANGED);
    });

    test("a refused push stops before the pull request and says why", async () => {
      const { push, create } = publish();
      push.mockRejectedValueOnce(new ReviewApiError("push_rejected"));
      await settle();
      click("Publish draft PR");
      inDialog("Publish draft PR");
      await settle();
      expect(create).not.toHaveBeenCalled();
      expect(alertText()).toBe(
        "Git, a hook or the remote refused the push. Run git push in a terminal to see why.",
      );
    });

    test("a push that may not have gone through stops before the pull request", async () => {
      const { push, create } = publish();
      push.mockResolvedValueOnce({ outcome: "unknown", remote_oid: null } as PushJson);
      await settle();
      click("Publish draft PR");
      inDialog("Publish draft PR");
      await settle();
      expect(create).not.toHaveBeenCalled();
      expect(alertText()).toBe(en["projects.sync.push_unknown"]);
    });

    test("a refused create says its words, and the push still counts as done", async () => {
      const { create, health, props } = publish();
      create.mockRejectedValueOnce(new PrActionsApiError("pr_exists"));
      await settle();
      click("Publish draft PR");
      inDialog("Publish draft PR");
      await settle();
      expect(alertText()).toBe("This branch already has an open pull request.");
      expect(health).toHaveBeenCalledTimes(2);
      expect(props.onGitChanged).toHaveBeenCalledWith(W);
      expect(props.onPrChanged).toHaveBeenCalledWith(W);
    });

    test("the button is off while it runs and a second press does nothing", async () => {
      let resolve!: () => void;
      const { create } = publish();
      create.mockImplementationOnce(
        () =>
          new Promise((r) => {
            resolve = () => r({ outcome: "created", number: 41, url: PR_URL } as never);
          }),
      );
      await settle();
      click("Publish draft PR");
      inDialog("Publish draft PR");
      await settle();
      const busy = screen.getByRole("button", { name: "Working…" }) as HTMLButtonElement;
      expect(busy.disabled).toBe(true);
      fireEvent.click(busy);
      expect(create).toHaveBeenCalledTimes(1);
      resolve();
      await settle();
    });

    test("a created pull request with no address still reads again", async () => {
      const { create, props } = publish();
      create.mockResolvedValueOnce({ outcome: "created", number: null, url: null } as never);
      await settle();
      click("Publish draft PR");
      inDialog("Publish draft PR");
      await settle();
      expect(props.onPrChanged).toHaveBeenCalledWith(W);
      expect(screen.queryByRole("alert")).toBeNull();
      expect(screen.getByText("The draft pull request is open on GitHub.")).toBeTruthy();
    });

    test("without the pull request client there is no button", async () => {
      setup({ row: rowOf(prFactsOf(null)) }, UNPUBLISHED, ["prActions"]);
      await settle();
      expect(screen.queryByRole("button", { name: "Publish draft PR" })).toBeNull();
    });
  });

  describe("Open draft PR", () => {
    const open = () => setup({ row: rowOf(prFactsOf(null)) }, PUSHED);

    test("asks first, then creates without pushing", async () => {
      const { push, create, props } = open();
      await settle();
      click("Open draft PR");
      expect(dialog().textContent).toContain(
        `Open a draft pull request from viki/fix-login into main on GitHub, titled "${TITLE}"? Anyone who can see the repository can see it.`,
      );
      inDialog("Open draft PR");
      await settle();
      expect(push).not.toHaveBeenCalled();
      expect(create).toHaveBeenCalledWith(T, {
        ...body,
        head_oid: OID,
        title: TITLE,
        base: "main",
      });
      expect(statusText("Draft pull request #41 is open on GitHub.")).toBeTruthy();
      expect(props.onPrChanged).toHaveBeenCalledWith(W);
    });

    test("the base stays the one shown even when the row's base changes under the card", async () => {
      const { create, props, rerender } = open();
      await settle();
      click("Open draft PR");
      expect(dialog().textContent).toContain("into main on GitHub");
      const moved = { name: "origin/develop", oid: "2".repeat(40), remote: "origin" } as const;
      const pushed = healthRow({ base_ahead: 1, remote: { ...READY, ahead: 0, behind: 0 } });
      const health = vi.fn(() => Promise.resolve(healthOf(pushed, moved)));
      rerender(<WorktreePage {...props} sync={{ ...props.sync, health } as never} />);
      await settle();
      inDialog("Open draft PR");
      await settle();
      expect(health).toHaveBeenCalled();
      const sent = (create.mock.calls[0] as unknown[])[1] as { base: string };
      expect(sent.base).toBe("main");
    });

    test("Cancel creates nothing", async () => {
      const { create } = open();
      await settle();
      click("Open draft PR");
      inDialog("Cancel");
      expect(create).not.toHaveBeenCalled();
    });

    test("a refusal reads in the catalog's words", async () => {
      const { create } = open();
      create.mockRejectedValueOnce(new PrActionsApiError("not_pushed"));
      await settle();
      click("Open draft PR");
      inDialog("Open draft PR");
      await settle();
      expect(alertText()).toBe("Push this branch first.");
    });
  });

  describe("Mark ready for review", () => {
    test("acts at once, with no card, on the pull request and the commit shown", async () => {
      const { ready, props } = setup({ row: rowOf(prFactsOf(prPull({ draft: true }))) }, SYNCED);
      await settle();
      click("Mark ready for review");
      expect(screen.queryByRole("alertdialog")).toBeNull();
      await settle();
      expect(ready).toHaveBeenCalledWith(T, { ...body, number: 41, head_oid: OID });
      expect(statusText("Pull request #41 is ready for review.")).toBeTruthy();
      expect(props.onPrChanged).toHaveBeenCalledWith(W);
    });

    test("a refusal says its words", async () => {
      const { ready } = setup({ row: rowOf(prFactsOf(prPull({ draft: true }))) }, SYNCED);
      ready.mockRejectedValueOnce(new PrActionsApiError("pr_changed"));
      await settle();
      click("Mark ready for review");
      await settle();
      expect(alertText()).toBe("The pull request changed on GitHub. Refresh and try again.");
    });
  });

  describe("Merge", () => {
    const merging = (pull: PrPull = prPull()) => setup({ row: rowOf(prFactsOf(pull)) }, SYNCED);
    const CONFIRM =
      'Squash-merge PR #41 "Fix login" into main at commit 444444444444? VIKI Agent then removes this worktree, its scratch folder, its local branch and the files Git ignores there, such as .env or local notes.';

    test("is offered for a pull request that is ready, as Merge #41", async () => {
      merging();
      await settle();
      expect(screen.getByText("Ready to merge")).toBeTruthy();
      expect(screen.getByRole("button", { name: "Merge #41" })).toBeTruthy();
    });

    test("asks first, naming the pull request, its title, the base and the 12-hex commit", async () => {
      const { merge } = merging();
      await settle();
      click("Merge #41");
      const text = dialog().textContent ?? "";
      expect(text).toContain(CONFIRM);
      for (const part of ["#41", '"Fix login"', "into main", "444444444444"]) {
        expect(text).toContain(part);
      }
      expect(text).not.toContain(PR_HEAD);
      inDialog("Cancel");
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(merge).not.toHaveBeenCalled();
    });

    test("sends exactly the commit the card named, not the checkout's own head", async () => {
      const { merge } = merging();
      await settle();
      click("Merge #41");
      inDialog("Merge #41");
      await settle();
      expect(merge).toHaveBeenCalledTimes(1);
      expect(merge).toHaveBeenCalledWith(T, {
        ...body,
        number: 41,
        head_oid: PR_HEAD,
        base: "main",
      });
      const sent = (merge.mock.calls[0] as unknown[])[1] as { head_oid: string };
      expect(sent.head_oid).toBe(PR_HEAD);
      expect(sent.head_oid).not.toBe(OID);
    });

    test("sends exactly the base the card showed, not the checkout's own base or a later one", async () => {
      const pull = prPull({ base: "release/2" });
      const { merge, props, rerender } = merging(pull);
      await settle();
      click("Merge #41");
      expect(dialog().textContent).toContain("into release/2");
      rerender(<WorktreePage {...props} row={rowOf(prFactsOf(prPull({ base: "develop" })))} />);
      inDialog("Merge #41");
      await settle();
      const sent = (merge.mock.calls[0] as unknown[])[1] as { base: string };
      expect(sent.base).toBe("release/2");
      expect(sent.base).not.toBe("main");
      expect(sent.base).not.toBe("develop");
    });

    test("the card keeps its pull request and commit when the row changes under it", async () => {
      const { merge, props, rerender } = merging();
      await settle();
      click("Merge #41");
      rerender(
        <WorktreePage
          {...props}
          row={rowOf(prFactsOf(prPull({ number: 42, headOid: "5".repeat(40), title: "Other" })))}
        />,
      );
      expect(dialog().textContent).toContain(CONFIRM);
      inDialog("Merge #41");
      await settle();
      expect(merge).toHaveBeenCalledWith(T, {
        ...body,
        number: 41,
        head_oid: PR_HEAD,
        base: "main",
      });
    });

    test("a merge with its worktree removed says so and calls onFinished with the decision", async () => {
      const onFinished = vi.fn();
      const { merge } = setup({ row: rowOf(prFactsOf(prPull())), onFinished }, SYNCED);
      const cleanup = decision({ worktree_id: T, reason: "merged" });
      merge.mockResolvedValueOnce({ outcome: "merged", number: 41, cleanup } as never);
      await settle();
      click("Merge #41");
      inDialog("Merge #41");
      await settle();
      expect(statusText("Merged PR #41 and cleaned up the worktree.")).toBeTruthy();
      expect(onFinished).toHaveBeenCalledWith(cleanup);
    });

    test("a merge whose worktree is kept says why and does not call onFinished", async () => {
      const onFinished = vi.fn();
      const { merge, props } = setup({ row: rowOf(prFactsOf(prPull())), onFinished }, SYNCED);
      merge.mockResolvedValueOnce({
        outcome: "merged",
        number: 41,
        cleanup: decision({ action: "keep", reason: "live" }),
      } as never);
      await settle();
      click("Merge #41");
      inDialog("Merge #41");
      await settle();
      expect(
        statusText("Merged PR #41. The worktree stays: A session, check or preview is using it."),
      ).toBeTruthy();
      expect(onFinished).not.toHaveBeenCalled();
      expect(props.onPrChanged).toHaveBeenCalledWith(W);
    });

    test("a merge whose worktree is kept for a protected folder says the worktree stays once", async () => {
      const { merge } = setup({ row: rowOf(prFactsOf(prPull())) }, SYNCED);
      merge.mockResolvedValueOnce({
        outcome: "merged",
        number: 41,
        cleanup: decision({ action: "keep", reason: "protected_inside" }),
      } as never);
      await settle();
      click("Merge #41");
      inDialog("Merge #41");
      await settle();
      expect(
        statusText(
          "Merged PR #41. The worktree stays: A protected folder, such as a vault, is inside it. Move that folder out of the worktree, then try again.",
        ),
      ).toBeTruthy();
    });

    test("a merge with no cleanup answer points to Clean up", async () => {
      const { merge } = merging();
      merge.mockResolvedValueOnce({ outcome: "merged", number: 41, cleanup: null } as never);
      await settle();
      click("Merge #41");
      inDialog("Merge #41");
      await settle();
      expect(
        statusText("Merged PR #41. The worktree stays: Its work is merged. Clean up to remove it."),
      ).toBeTruthy();
    });

    test("a queued merge says it is queued", async () => {
      const { merge } = merging();
      merge.mockResolvedValueOnce({ outcome: "queued", number: 41, cleanup: null } as never);
      await settle();
      click("Merge #41");
      inDialog("Merge #41");
      await settle();
      expect(
        statusText("PR #41 is in GitHub's merge queue. It merges when the queue gets to it."),
      ).toBeTruthy();
    });

    test("a refusal says its words and reads the pull request again", async () => {
      const { merge, props } = merging();
      merge.mockRejectedValueOnce(new PrActionsApiError("merge_refused"));
      await settle();
      click("Merge #41");
      inDialog("Merge #41");
      await settle();
      expect(alertText()).toBe(
        "GitHub didn't accept it. Open the pull request on GitHub to see why.",
      );
      expect(props.onPrChanged).toHaveBeenCalledWith(W);
    });

    test("a folder without its identity cannot merge", async () => {
      const bare = folder();
      delete bare.root_physical_id;
      setup({ row: rowOf(prFactsOf(prPull())), folder: bare }, SYNCED);
      await settle();
      expect(
        (screen.getByRole("button", { name: "Merge #41" }) as HTMLButtonElement).disabled,
      ).toBe(true);
    });

    test("without the pull request client there is no button", async () => {
      setup({ row: rowOf(prFactsOf(prPull())) }, SYNCED, ["prActions"]);
      await settle();
      expect(screen.queryByRole("button", { name: "Merge #41" })).toBeNull();
    });
  });

  describe("Send failures and Send review to chat", () => {
    const failing: PullCheckJson = {
      name: "test",
      kind: "check_run",
      status: "COMPLETED",
      conclusion: "FAILURE",
      link: RUN,
    };
    const apiPull = (over: Partial<PullJson> = {}): PullJson => ({
      number: 41,
      title: "Fix login",
      url: PR_URL,
      state: "OPEN",
      is_draft: false,
      review_decision: null,
      head_ref_name: "viki/fix-login",
      head_ref_oid: PR_HEAD,
      updated_at: null,
      checks: [failing],
      ...over,
    });
    const said: PullCommentsJson = {
      reviews: [
        {
          author: "alice",
          state: "CHANGES_REQUESTED",
          body: "Please split it.",
          submitted_at: null,
        },
      ],
      comments: [],
      line_comments: [],
      cut: false,
    };
    function sending(
      chats: { session_id: string; title: string }[] = [],
      answer: string | null = null,
    ) {
      const onSendToChat = vi.fn(async (_target: unknown, _text: string) => answer);
      const status = vi.fn(async () => ({ pull: apiPull(), others: [], head_matches: true }));
      const comments = vi.fn(async () => ({
        pull: apiPull({ review_decision: "CHANGES_REQUESTED" }),
        others: [],
        head_matches: true,
        ...said,
      }));
      const api = { status, comments, project: vi.fn() } as unknown as PullsApi;
      const pulls: ReviewPulls = { api, chatsIn: vi.fn(() => chats), onSendToChat };
      return { api, status, pulls, onSendToChat };
    }
    const failed = () => rowOf(prFactsOf(prPull({ checks: "failed" })));
    const changes = () => rowOf(prFactsOf(prPull({ review: "changes_requested" })));

    test("Send failures to chat puts the failed checks in a new chat's box and sends nothing", async () => {
      const { pulls, api, onSendToChat } = sending();
      const { create, ready, merge } = setup({ row: failed(), pulls }, SYNCED);
      await settle();
      click("Send failures to chat");
      await settle();
      expect(api.status).toHaveBeenCalledWith(W, T, expect.anything());
      expect(onSendToChat).toHaveBeenCalledWith(
        { workspace_id: W, worktree_id: T },
        failuresDraft(apiPull()),
      );
      expect(statusText(SENT_WORDS)).toBeTruthy();
      for (const write of [create, ready, merge]) expect(write).not.toHaveBeenCalled();
    });

    test("with one chat in the worktree the draft goes to that chat", async () => {
      const { pulls, onSendToChat } = sending([{ session_id: "s1", title: "Fix login redirect" }]);
      setup({ row: failed(), pulls }, SYNCED);
      await settle();
      click("Send failures to chat");
      await settle();
      expect(onSendToChat).toHaveBeenCalledWith({ session_id: "s1" }, failuresDraft(apiPull()));
    });

    test("with several chats it asks which one, and Cancel puts nothing anywhere", async () => {
      const { pulls, onSendToChat } = sending([
        { session_id: "s1", title: "One" },
        { session_id: "s2", title: "Two" },
      ]);
      setup({ row: failed(), pulls }, SYNCED);
      await settle();
      click("Send failures to chat");
      await settle();
      expect(onSendToChat).not.toHaveBeenCalled();
      click("Cancel");
      expect(onSendToChat).not.toHaveBeenCalled();
      click("Send failures to chat");
      await settle();
      click("Two");
      await settle();
      expect(onSendToChat).toHaveBeenCalledWith({ session_id: "s2" }, failuresDraft(apiPull()));
      expect(statusText(SENT_WORDS)).toBeTruthy();
    });

    test("Send review to chat reads the comments and puts the review in the box", async () => {
      const { pulls, api, onSendToChat } = sending();
      setup({ row: changes(), pulls }, SYNCED);
      await settle();
      click("Send review to chat");
      await settle();
      expect(api.comments).toHaveBeenCalledWith(W, T, expect.anything());
      expect(onSendToChat).toHaveBeenCalledWith(
        { workspace_id: W, worktree_id: T },
        pullDraft(apiPull({ review_decision: "CHANGES_REQUESTED" }), said),
      );
      expect(statusText(SENT_WORDS)).toBeTruthy();
    });

    test("nothing to send says so", async () => {
      const { pulls, status, onSendToChat } = sending();
      status.mockResolvedValueOnce({
        pull: apiPull({ checks: [] }),
        others: [],
        head_matches: true,
      });
      setup({ row: failed(), pulls }, SYNCED);
      await settle();
      click("Send failures to chat");
      await settle();
      expect(onSendToChat).not.toHaveBeenCalled();
      expect(statusText("There are no review comments or failed checks to send.")).toBeTruthy();
    });

    test("a pull request that is no longer the one shown is not sent", async () => {
      const { pulls, status, onSendToChat } = sending();
      status.mockResolvedValueOnce({
        pull: apiPull({ number: 42 }),
        others: [],
        head_matches: true,
      });
      setup({ row: failed(), pulls }, SYNCED);
      await settle();
      click("Send failures to chat");
      await settle();
      expect(onSendToChat).not.toHaveBeenCalled();
      expect(alertText()).toBe("The pull request changed on GitHub. Refresh and try again.");
    });

    test("a chat whose box is busy says so", async () => {
      const { pulls } = sending([], "draft_busy");
      setup({ row: failed(), pulls }, SYNCED);
      await settle();
      click("Send failures to chat");
      await settle();
      expect(alertText()).toBe(
        "That chat's message box is busy. Wait until it is saved or sent, then try again.",
      );
    });

    test("a read that fails says why", async () => {
      const { pulls, status } = sending();
      status.mockRejectedValueOnce(new PullsApiError("gh_failed"));
      setup({ row: failed(), pulls }, SYNCED);
      await settle();
      click("Send failures to chat");
      await settle();
      expect(alertText()).toBe(
        "The GitHub CLI (gh) couldn't read the pull request. Try again later.",
      );
    });

    test("without the pull request reader there is no button", async () => {
      setup({ row: failed() }, SYNCED, ["pulls"]);
      await settle();
      expect(screen.queryByRole("button", { name: "Send failures to chat" })).toBeNull();
    });
  });

  describe("waiting", () => {
    test("Waiting for checks is text with no button", async () => {
      setup({ row: rowOf(prFactsOf(prPull({ checks: "pending" }))) }, SYNCED);
      await settle();
      expect(screen.getByText("Waiting for checks")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Waiting/ })).toBeNull();
    });

    test("Waiting for review is text with no button", async () => {
      setup({ row: rowOf(prFactsOf(prPull({ review: "required" }))) }, SYNCED);
      await settle();
      expect(screen.getByText("Waiting for review")).toBeTruthy();
      expect(screen.queryByRole("button", { name: /Waiting/ })).toBeNull();
    });
  });

  describe("Remove worktree", () => {
    test("for a pull request closed without merging opens the remove dialog", async () => {
      const onRemove = vi.fn();
      setup({ row: rowOf(prFactsOf(prPull({ state: "closed" }))), onRemove }, SYNCED);
      await settle();
      click("Remove worktree");
      expect(onRemove).toHaveBeenCalledTimes(1);
    });

    test("without a way to remove there is no button", async () => {
      setup({ row: rowOf(prFactsOf(prPull({ state: "closed" }))) }, SYNCED);
      await settle();
      expect(screen.queryByRole("button", { name: "Remove worktree" })).toBeNull();
    });
  });

  describe("when the GitHub CLI is missing or signed out", () => {
    const INSTALL = "Install the GitHub CLI (gh) to open pull requests from here.";
    const SIGNED_OUT =
      "The GitHub CLI (gh) isn't signed in. Run gh auth login in a terminal, or open the pull request on GitHub.";

    test("missing: says to install gh, with an Install gh link", async () => {
      const { props } = setup({ row: rowOf(ghFacts("gh_missing")) }, UNPUBLISHED);
      await settle();
      expect(screen.getByText(INSTALL)).toBeTruthy();
      click("Install gh");
      expect(props.review.onOpenUrl).toHaveBeenCalledWith(GH_INSTALL_URL);
    });

    test("signed out: says to sign in, with no install link", async () => {
      setup({ row: rowOf(ghFacts("gh_signed_out")) }, UNPUBLISHED);
      await settle();
      expect(screen.getByText(SIGNED_OUT)).toBeTruthy();
      expect(screen.queryByRole("button", { name: "Install gh" })).toBeNull();
    });

    test("Push, then open on GitHub pushes first, then opens the compare page", async () => {
      const { push, create, props } = setup({ row: rowOf(ghFacts("gh_missing")) }, UNPUBLISHED);
      await settle();
      click("Push, then open on GitHub");
      await settle();
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(push).toHaveBeenCalledWith(W, {
        ...body,
        remote: "origin",
        branch: "viki/fix-login",
        head_oid: OID,
      });
      const open = props.review.onOpenUrl as ReturnType<typeof vi.fn>;
      expect(open).toHaveBeenCalledWith(COMPARE);
      expect(push.mock.invocationCallOrder[0]).toBeLessThan(open.mock.invocationCallOrder[0] ?? 0);
      expect(create).not.toHaveBeenCalled();
    });

    test("a refused push opens nothing", async () => {
      const { push, props } = setup({ row: rowOf(ghFacts("gh_missing")) }, UNPUBLISHED);
      push.mockRejectedValueOnce(new ReviewApiError("push_rejected"));
      await settle();
      click("Push, then open on GitHub");
      await settle();
      expect(props.review.onOpenUrl).not.toHaveBeenCalled();
      expect(alertText()).toBe(
        "Git, a hook or the remote refused the push. Run git push in a terminal to see why.",
      );
    });

    test("Open on GitHub opens the compare page and pushes nothing", async () => {
      const { push, create, props } = setup({ row: rowOf(ghFacts("gh_signed_out")) }, PUSHED);
      await settle();
      click("Open on GitHub");
      expect(props.review.onOpenUrl).toHaveBeenCalledWith(COMPARE);
      expect(push).not.toHaveBeenCalled();
      expect(create).not.toHaveBeenCalled();
    });

    test("needs no pull request client", async () => {
      const { props } = setup({ row: rowOf(ghFacts("gh_signed_out")) }, PUSHED, ["prActions"]);
      await settle();
      click("Open on GitHub");
      expect(props.review.onOpenUrl).toHaveBeenCalledWith(COMPARE);
    });
  });

  describe("refusals", () => {
    test.each(PR_ACTION_REFUSALS)("%s shows its projects.refusal text", async (code) => {
      const key = `projects.refusal.${code}` as keyof typeof en;
      expect(Object.hasOwn(en, key)).toBe(true);
      const { ready } = setup({ row: rowOf(prFactsOf(prPull({ draft: true }))) }, SYNCED);
      ready.mockRejectedValueOnce(new PrActionsApiError(code));
      await settle();
      click("Mark ready for review");
      await settle();
      expect(alertText()).toBe(en[key]);
    });

    test("a code the catalog does not know, and a failure with no code, read as the generic line", async () => {
      const { ready } = setup({ row: rowOf(prFactsOf(prPull({ draft: true }))) }, SYNCED);
      ready.mockRejectedValueOnce(new PrActionsApiError("something_new"));
      await settle();
      click("Mark ready for review");
      await settle();
      expect(alertText()).toBe("That did not work. Try again.");
    });

    const FOLDER = "This folder changed. Reopen the project and try again.";
    const GIT = "Git could not do this. Try again later.";
    const MAY = "GitHub may have finished it. Refresh to see whether it went through.";
    const SETTINGS = en["worktrees.refusal.git_settings_changed"];
    const BRANCH =
      "VIKI Agent can't use this branch name. Rename the branch with Git, then try again.";
    const NOT_REPO =
      "This folder is not the top folder of a Git repository. Add the repository's top folder as a project, then try again.";
    test.each([
      ["root_unavailable", FOLDER],
      ["unknown_workspace", FOLDER],
      ["vault_locked", FOLDER],
      ["git_settings_changed", SETTINGS],
      ["git_failed", GIT],
      ["git_unavailable", GIT],
      ["not_repository", NOT_REPO],
      ["unsupported_branch", BRANCH],
      ["gh_invalid_output", MAY],
      ["merge_unconfirmed", MAY],
    ])(
      "%s on a pull request write has its own words, not the generic line",
      async (code, words) => {
        const { ready } = setup({ row: rowOf(prFactsOf(prPull({ draft: true }))) }, SYNCED);
        ready.mockRejectedValueOnce(new PrActionsApiError(code));
        await settle();
        click("Mark ready for review");
        await settle();
        expect(alertText()).toBe(words);
      },
    );

    const MAYBE = "GitHub may have finished it. Refresh to see whether it went through.";
    test.each([
      ["gh_failed", new PrActionsApiError("gh_failed")],
      ["unavailable", new PrActionsApiError("unavailable")],
      ["a network error", new TypeError("Failed to fetch")],
      // A Chromium DOMException is an Error with a numeric `code` (20 for AbortError).
      [
        "the client's timeout",
        Object.assign(new Error("The operation was aborted."), { name: "AbortError", code: 20 }),
      ],
    ])("%s on a merge says GitHub may have finished it", async (_name, error) => {
      const { merge } = setup({ row: rowOf(prFactsOf(prPull())) }, SYNCED);
      merge.mockRejectedValueOnce(error);
      await settle();
      click("Merge #41");
      inDialog("Merge #41");
      await settle();
      expect(alertText()).toBe(MAYBE);
    });

    test("a create that cannot be read says GitHub may have finished it", async () => {
      const { create } = setup({ row: rowOf(prFactsOf(null)) }, PUSHED);
      create.mockRejectedValueOnce(new PrActionsApiError("unavailable"));
      await settle();
      click("Open draft PR");
      inDialog("Open draft PR");
      await settle();
      expect(alertText()).toBe(MAYBE);
    });
  });

  describe("while a chat's turn runs here", () => {
    const running = () =>
      prFactsOf(prPull(), { chats: { count: 1, waitingId: null, runningId: "s1" } });

    test("no pull request action is offered", async () => {
      setup({ row: rowOf(running()), chats: [chat1] }, SYNCED);
      await settle();
      expect(
        screen.queryByRole("button", { name: /Merge|Publish|Open draft|Mark ready/ }),
      ).toBeNull();
      expect(screen.getByRole("button", { name: "Open chat" })).toBeTruthy();
    });

    test("a reply that starts while Merge asks closes the card, and nothing is sent", async () => {
      const { merge, props, rerender } = setup({ row: rowOf(prFactsOf(prPull())) }, SYNCED);
      await settle();
      click("Merge #41");
      expect(screen.getByRole("alertdialog")).toBeTruthy();
      rerender(<WorktreePage {...props} row={rowOf(running())} chats={[chat1]} />);
      await settle();
      expect(screen.queryByRole("alertdialog")).toBeNull();
      rerender(<WorktreePage {...props} row={rowOf(prFactsOf(prPull()))} />);
      await settle();
      expect(screen.queryByRole("alertdialog")).toBeNull();
      expect(merge).not.toHaveBeenCalled();
    });
  });

  describe("a Bot's copy", () => {
    test("is offered no pull request action", async () => {
      setup({ row: rowOf(prFactsOf(prPull(), { bot: true }), { bot: true }) }, SYNCED);
      await settle();
      expect(
        screen.queryByRole("button", { name: /Merge|Publish|Open draft|Mark ready/ }),
      ).toBeNull();
    });
  });

  describe("a card's Bot copy", () => {
    const CARD = { vault_id: "00000000-0000-4000-8000-0000000000c1", ref: "kanban/fix-login.md" };
    /** A Bot copy made for a Kanban card: `bot` and `card` both set, as `projectRows` does. */
    const cardRow = (pull: PrPull | null) => {
      const f: ProjectFacts & { card: boolean } = {
        ...prFactsOf(pull, { bot: true }),
        card: true,
      };
      return rowOf(f, { bot: true, origin: "bot", card: CARD });
    };

    test("keeps Merge, and sends exactly the commit the card named", async () => {
      const { merge } = setup({ row: cardRow(prPull()) }, SYNCED);
      await settle();
      click("Merge #41");
      inDialog("Merge #41");
      await settle();
      expect(merge).toHaveBeenCalledWith(T, {
        ...body,
        number: 41,
        head_oid: PR_HEAD,
        base: "main",
      });
    });

    test("keeps Mark ready for its draft", async () => {
      const { ready } = setup({ row: cardRow(prPull({ draft: true })) }, SYNCED);
      await settle();
      click("Mark ready for review");
      await settle();
      expect(ready).toHaveBeenCalledWith(T, { ...body, head_oid: OID, number: 41 });
    });

    test("with no pull request offers Open card, which opens the card the row names", async () => {
      const onOpenCard = vi.fn();
      const { create, push } = setup({ row: cardRow(null), onOpenCard }, PUSHED);
      await settle();
      expect(screen.queryByRole("button", { name: /Publish|Open draft/ })).toBeNull();
      click("Open card");
      expect(onOpenCard).toHaveBeenCalledWith(CARD);
      expect(create).not.toHaveBeenCalled();
      expect(push).not.toHaveBeenCalled();
    });

    test("offers no Open card without the app's handler", async () => {
      setup({ row: cardRow(null) }, PUSHED);
      await settle();
      expect(screen.queryByRole("button", { name: "Open card" })).toBeNull();
    });

    describe("Merge finishes the card", () => {
      const mergeCard = async (onCardMerged: NonNullable<WorktreePageProps["onCardMerged"]>) => {
        const view = setup({ row: cardRow(prPull()), onCardMerged }, SYNCED);
        await settle();
        click("Merge #41");
        inDialog("Merge #41");
        await settle();
        return view;
      };

      test("a merged card copy calls onCardMerged once with the card and the number, and says the card is done", async () => {
        const onCardMerged = vi.fn(() => Promise.resolve(true));
        await mergeCard(onCardMerged);
        expect(onCardMerged).toHaveBeenCalledTimes(1);
        expect(onCardMerged).toHaveBeenCalledWith(CARD, 41, T);
        expect(
          statusText("Merged PR #41 and cleaned up the worktree. The card is done."),
        ).toBeTruthy();
      });

      test("false says to approve the card on Kanban", async () => {
        await mergeCard(vi.fn(() => Promise.resolve(false)));
        expect(
          statusText(
            "Merged PR #41 and cleaned up the worktree. Approve the card on Kanban to finish.",
          ),
        ).toBeTruthy();
      });

      test.each([
        [true, "The card is done."],
        [false, "Approve the card on Kanban to finish."],
      ])(
        "a cleaned merge hands onFinished the sentence for %s, for the note that stays",
        async (answer, sentence) => {
          const onFinished = vi.fn();
          const { merge } = setup(
            {
              row: cardRow(prPull()),
              onFinished,
              onCardMerged: vi.fn(() => Promise.resolve(answer)),
            },
            SYNCED,
          );
          const cleanup = decision({ worktree_id: T, reason: "merged" });
          merge.mockResolvedValueOnce({ outcome: "merged", number: 41, cleanup } as never);
          await settle();
          click("Merge #41");
          inDialog("Merge #41");
          await settle();
          expect(onFinished).toHaveBeenCalledTimes(1);
          expect(onFinished).toHaveBeenCalledWith(cleanup, sentence);
        },
      );

      test("null (the card was not in review) adds no sentence, cleaned or kept", async () => {
        for (const merged of [decision({ worktree_id: T, reason: "merged" }), null]) {
          const onFinished = vi.fn();
          const onCardMerged = vi.fn(() => Promise.resolve(null));
          const { merge } = setup({ row: cardRow(prPull()), onFinished, onCardMerged }, SYNCED);
          merge.mockResolvedValueOnce({ outcome: "merged", number: 41, cleanup: merged } as never);
          await settle();
          click("Merge #41");
          inDialog("Merge #41");
          await settle();
          expect(onCardMerged).toHaveBeenCalledTimes(1);
          expect(
            statusText(
              merged === null
                ? "Merged PR #41. The worktree stays: Its work is merged. Clean up to remove it."
                : "Merged PR #41 and cleaned up the worktree.",
            ),
          ).toBeTruthy();
          // No second argument: `toHaveBeenCalledWith(merged)` fails on an extra one.
          if (merged !== null) expect(onFinished).toHaveBeenCalledWith(merged);
          cleanup();
        }
      });

      test("a throw says the same, and the merge still shows as done", async () => {
        await mergeCard(vi.fn(() => Promise.reject(new Error("boom"))));
        expect(
          statusText(
            "Merged PR #41 and cleaned up the worktree. Approve the card on Kanban to finish.",
          ),
        ).toBeTruthy();
      });

      test("a kept worktree's text also takes the card's words", async () => {
        const onCardMerged = vi.fn(() => Promise.resolve(true));
        const { merge } = setup({ row: cardRow(prPull()), onCardMerged }, SYNCED);
        merge.mockResolvedValueOnce({ outcome: "merged", number: 41, cleanup: null } as never);
        await settle();
        click("Merge #41");
        inDialog("Merge #41");
        await settle();
        expect(onCardMerged).toHaveBeenCalledWith(CARD, 41, T);
        expect(
          statusText(
            "Merged PR #41. The worktree stays: Its work is merged. Clean up to remove it. The card is done.",
          ),
        ).toBeTruthy();
      });

      test("a queued merge never calls it and adds no card words", async () => {
        const onCardMerged = vi.fn(() => Promise.resolve(true));
        const { merge } = setup({ row: cardRow(prPull()), onCardMerged }, SYNCED);
        merge.mockResolvedValueOnce({ outcome: "queued", number: 41, cleanup: null } as never);
        await settle();
        click("Merge #41");
        inDialog("Merge #41");
        await settle();
        expect(onCardMerged).not.toHaveBeenCalled();
        expect(
          statusText("PR #41 is in GitHub's merge queue. It merges when the queue gets to it."),
        ).toBeTruthy();
      });

      test("a refused merge never calls it", async () => {
        const onCardMerged = vi.fn(() => Promise.resolve(true));
        const { merge } = setup({ row: cardRow(prPull()), onCardMerged }, SYNCED);
        merge.mockRejectedValueOnce(new PrActionsApiError("merge_refused"));
        await settle();
        click("Merge #41");
        inDialog("Merge #41");
        await settle();
        expect(onCardMerged).not.toHaveBeenCalled();
      });

      test("a worktree that is not a card's copy never calls it", async () => {
        const onCardMerged = vi.fn(() => Promise.resolve(true));
        setup({ row: rowOf(prFactsOf(prPull())), onCardMerged }, SYNCED);
        await settle();
        click("Merge #41");
        inDialog("Merge #41");
        await settle();
        expect(onCardMerged).not.toHaveBeenCalled();
        expect(statusText("Merged PR #41 and cleaned up the worktree.")).toBeTruthy();
      });

      test("a worktree linked to a card but not its Bot copy never calls it", async () => {
        const onCardMerged = vi.fn(() => Promise.resolve(true));
        setup({ row: rowOf(prFactsOf(prPull()), { card: CARD }), onCardMerged }, SYNCED);
        await settle();
        click("Merge #41");
        inDialog("Merge #41");
        await settle();
        expect(onCardMerged).not.toHaveBeenCalled();
        expect(statusText("Merged PR #41 and cleaned up the worktree.")).toBeTruthy();
      });

      test("a card copy with no handler merges as before", async () => {
        setup({ row: cardRow(prPull()) }, SYNCED);
        await settle();
        click("Merge #41");
        inDialog("Merge #41");
        await settle();
        expect(statusText("Merged PR #41 and cleaned up the worktree.")).toBeTruthy();
      });
    });
  });

  describe("the page asks for its project's pull requests again", () => {
    const asked = (onPrChanged: ReturnType<typeof vi.fn>) => onPrChanged.mock.calls.length;

    test("when it opens, on Refresh and on a tab change", async () => {
      const onPrChanged = vi.fn();
      // Refresh shows while Git is unknown.
      setup({ onPrChanged }, new Error("boom"));
      await settle();
      expect(onPrChanged).toHaveBeenCalledWith(W);
      expect(asked(onPrChanged)).toBe(1);
      click("Refresh");
      await settle();
      expect(asked(onPrChanged)).toBe(2);
      tab("Previews");
      await settle();
      expect(asked(onPrChanged)).toBe(3);
      tab("Previews");
      await settle();
      expect(asked(onPrChanged)).toBe(3);
    });

    test("not when a chat's reply starts or settles", async () => {
      const onPrChanged = vi.fn();
      const { props, rerender } = setup({ onPrChanged });
      await settle();
      const run = (runningId: string | null) =>
        rerender(
          <WorktreePage
            {...props}
            row={rowOf(facts({ chats: { count: 1, waitingId: null, runningId } }))}
          />,
        );
      run("s1");
      await settle();
      run(null);
      await settle();
      expect(asked(onPrChanged)).toBe(1);
    });
  });

  test("a push from the main button tells the app the pull request may have changed", async () => {
    const { props } = setup(
      {},
      healthOf(healthRow({ base_ahead: 2, remote: { ...READY, ahead: 2, behind: 0 } }), REMOTE),
    );
    await settle();
    click("Push 2 commits");
    await settle();
    expect(props.onPrChanged).toHaveBeenCalledWith(W);
  });
});

describe("leaving the page while a write runs", () => {
  test("a Merge that finishes after the page is gone does not call onFinished", async () => {
    const onFinished = vi.fn();
    const { merge, unmount } = setup({ row: rowOf(prFactsOf(prPull())), onFinished }, SYNCED);
    let resolve: (value: unknown) => void = () => {};
    merge.mockReturnValueOnce(new Promise((r) => (resolve = r)) as never);
    await settle();
    click("Merge #41");
    inDialog("Merge #41");
    await settle();
    unmount();
    await act(async () => {
      resolve({ outcome: "merged", number: 41, cleanup: decision() });
    });
    expect(onFinished).not.toHaveBeenCalled();
  });

  test("a Clean up that finishes after the page is gone does not call onFinished", async () => {
    const onFinished = vi.fn();
    const { done, unmount } = setup({ row: rowOf(facts({ merged: true })), onFinished });
    let resolve: (value: DecisionJson) => void = () => {};
    done.mockReturnValueOnce(new Promise<DecisionJson>((r) => (resolve = r)));
    await settle();
    click("Clean up");
    inDialog("Clean up");
    await settle();
    unmount();
    await act(async () => {
      resolve(decision());
    });
    expect(onFinished).not.toHaveBeenCalled();
  });
});

test("coming back to the window reads Git again, at most once in 10 seconds", async () => {
  const { health } = setup({}, healthOf(healthRow({ changes: 2 })));
  await settle();
  expect(screen.getByRole("button", { name: "Commit…" })).toBeTruthy();
  health.mockResolvedValue(healthOf(healthRow({ head_oid: NEW_OID })));
  const back = async () => {
    act(() => void window.dispatchEvent(new Event("focus")));
    await settle();
  };
  await back();
  expect(health).toHaveBeenCalledTimes(1);
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);
  await back();
  now.mockRestore();
  expect(health).toHaveBeenCalledTimes(2);
  expect(screen.queryByRole("button", { name: "Commit…" })).toBeNull();
});

test("Changes reads again only when Git moved while the user was away", async () => {
  const row = (changes: number) => async () => healthOf(healthRow({ changes }));
  const { health, props, rerender } = setup({}, healthOf(healthRow({ changes: 2 })));
  await settle();
  const reads = () => seen.review.at(-1)?.reloadKey;
  const first = reads();
  const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 11_000);
  const back = async (changes: number) => {
    health.mockImplementation(row(changes));
    act(() => void window.dispatchEvent(new Event("focus")));
    await settle();
  };
  await back(2);
  health.mockImplementation(row(3));
  const chats = { ...props.row.facts.chats, runningId: "s1" };
  rerender(
    <WorktreePage {...props} row={{ ...props.row, facts: { ...props.row.facts, chats } }} />,
  );
  await settle();
  expect(health).toHaveBeenCalledTimes(3);
  expect(reads()).toBe(first);
  now.mockReturnValue(Date.now() + 11_000);
  await back(4);
  now.mockRestore();
  expect(reads()).not.toBe(first);
});

describe("a control that is off says why", () => {
  const { root_physical_id: _, ...rest } = folder();
  const withoutRootId = rest as WorkspaceJson;
  const more = (name: string) => screen.getByRole("menuitem", { name }).getAttribute("title");
  const titleOf = (name: string) => screen.getByRole("button", { name }).getAttribute("title");

  test("the main button while no branch is checked out", async () => {
    const row = healthRow({
      branch: null,
      base_ahead: 2,
      remote: { ...READY, ahead: 2, behind: 0 },
    });
    setup({}, healthOf(row, REMOTE));
    await settle();
    expect(titleOf("Push 2 commits")).toBe("No branch is checked out.");
  });

  test("the main button while the folder can't be changed", async () => {
    setup(
      {
        row: rowOf(prFactsOf(prPull({ draft: true }))),
        folder: withoutRootId,
      },
      SYNCED,
    );
    await settle();
    expect(titleOf("Mark ready for review")).toBe("This folder can't be changed now.");
  });

  test("the main button and More while a step runs", async () => {
    const { update } = setup();
    update.mockReturnValue(new Promise(() => {}));
    await settle();
    openMore();
    fireEvent.click(screen.getByRole("menuitem", { name: "Update from base" }));
    await settle();
    openMore();
    expect(more("Update from base")).toBe("Wait until the current step ends.");
  });

  test.each([
    [
      "a chat's turn runs",
      { row: rowOf(facts({ chats: { count: 1, waitingId: null, runningId: "s1" } })) },
      healthOf(),
      "A chat is working here. Wait until its turn ends.",
    ],
    [
      "no branch is checked out",
      {},
      healthOf(healthRow({ branch: null })),
      "No branch is checked out.",
    ],
    [
      "the folder can't be changed",
      { folder: withoutRootId },
      healthOf(),
      "This folder can't be changed now.",
    ],
    [
      "a merge is in progress",
      {},
      healthOf(healthRow({ operation: "merge" })),
      "An operation such as a merge is in progress.",
    ],
  ])("Update from base while %s", async (_name, over, answer, words) => {
    setup(over, answer);
    await settle();
    openMore();
    expect(more("Update from base")).toBe(words);
  });

  test("Abort merge while a chat's turn runs", async () => {
    setup(
      { row: rowOf(facts({ chats: { count: 1, waitingId: null, runningId: "s1" } })) },
      healthOf(healthRow({ operation: "merge" })),
    );
    await settle();
    openMore();
    expect(more("Abort merge…")).toBe("A chat is working here. Wait until its turn ends.");
  });

  test("the Changes tab while a chat's turn runs", async () => {
    setup({ row: rowOf(facts({ chats: { count: 1, waitingId: null, runningId: "s1" } })) });
    await settle();
    expect(screen.getByRole("button", { name: "review-inner" }).closest("fieldset")?.title).toBe(
      "A chat is working here. Wait until its turn ends.",
    );
  });
});
