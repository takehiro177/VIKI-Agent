import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { ChecksApi } from "../../clients/code/checksApi";
import type { PreviewsApi } from "../../clients/code/previewsApi";
import { type PushJson, type ReviewApi, ReviewApiError } from "../../clients/code/reviewApi";
import { type DecisionJson, type RootsApi, RootsApiError } from "../../clients/code/rootsApi";
import {
  type HealthBaseJson,
  type HealthJson,
  type HealthWorktreeJson,
  SyncApiError,
  type UpdateJson,
} from "../../clients/code/syncApi";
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
  without: readonly ("checks" | "previews" | "pulls" | "sync")[] = [],
) {
  const health = vi.fn(() =>
    answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer),
  );
  const update = vi.fn(() => Promise.resolve(updated()));
  const abort = vi.fn(() => Promise.resolve({ outcome: "aborted" as const, head_oid: OID }));
  const push = vi.fn(() => Promise.resolve({ outcome: "pushed", remote_oid: NEW_OID } as PushJson));
  const done = vi.fn(() => Promise.resolve(decision()));
  const props: WorktreePageProps = {
    row: rowOf(),
    folder: folder(),
    api: { done } as unknown as RootsApi,
    review: { api: { push } as unknown as ReviewApi, onOpenUrl: vi.fn() },
    sync: { health, update, abort },
    onGitChanged: vi.fn(),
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
  return { props, done, health, update, abort, push, ...view };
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
    setup({ onOpenTerminal: vi.fn(), onOpenInVsCode: vi.fn(), onRemove: vi.fn() });
    await settle();
    openMore();
    expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
      "Open terminal",
      "Open in VS Code",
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
    expect(statusText("Updated from the last fetched main. Fetch was offline.")).toBeTruthy();
  });

  test("up to date says so", async () => {
    const { update } = setup({}, behindBase);
    update.mockResolvedValueOnce(updated({ outcome: "up_to_date", head_oid: OID }));
    await settle();
    click("Update from base");
    await settle();
    expect(statusText("Already up to date.")).toBeTruthy();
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
    ["checkout_busy", "A chat runs there. Close it first."],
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
      "Pulled from origin/viki/fix-login. The push did not go through: The remote rejected the push.",
    );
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
    ["push_rejected", "The remote rejected the push."],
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
