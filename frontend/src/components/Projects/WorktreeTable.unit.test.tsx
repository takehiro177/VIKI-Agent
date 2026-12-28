import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { OutsideApi } from "../../clients/code/outsideApi";
import {
  type ArchiveJson,
  type DecisionJson,
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import type { StorageJson, StorageWorktreeJson } from "../../clients/code/storageApi";
import { en as EN } from "../../i18n/index";
import {
  type ChatActivity,
  type DecisionRead,
  type PendingCreation,
  type ProjectGroup,
  type ProjectRow,
  projectRows,
} from "../../state/projects";
import type { PrFacts, PrPull } from "../../state/pullFacts";
import { refreshRoots, resetRoots, useRoots } from "../../state/sessionRoots";
import { gitWords, outcomeWords, refusalText, WorktreeTable } from "./WorktreeTable";

const W = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000a2";
const OID = "0123456789abcdef0123456789abcdef01234567";

afterEach(() => {
  cleanup();
  resetRoots();
  vi.restoreAllMocks();
});

const folder = (rootId: string | null = "1:2", policy = "ordinary") =>
  ({
    workspace_id: W,
    kind: "code",
    name: "Alpha",
    policy,
    policy_revision: 3,
    root_physical_id: rootId ?? undefined,
    root: "C:/code/alpha",
    root_available: true,
  }) as WorkspaceJson;

let counter = 0;
const worktree = (over: Partial<WorktreeJson> = {}): WorktreeJson => {
  counter += 1;
  return {
    worktree_id: `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`,
    workspace_id: W,
    branch: `viki/b${counter}`,
    base_oid: OID,
    path: `C:\\area\\wt${counter}`,
    state: "ready",
    created_at: `2026-10-03T10:00:0${counter % 10}Z`,
    updated_at: "2026-10-03T10:00:00Z",
    ...over,
  };
};

/** A stub whose list is what the "server" holds. */
function stub(
  held: WorktreeJson[] = [],
  over: Partial<RootsApi> = {},
  roots: SessionRootJson[] = [],
): RootsApi {
  return {
    roots: vi.fn().mockResolvedValue({ roots, truncated: false }),
    worktrees: vi.fn().mockImplementation(async () => ({ worktrees: [...held], truncated: false })),
    record: vi.fn(),
    create: vi.fn(),
    remove: vi.fn(),
    archives: vi.fn().mockResolvedValue({ enabled: true, archives: [] }),
    cleanup: vi.fn().mockResolvedValue([]),
    restore: vi.fn(),
    ...over,
  };
}

const settle = () => act(async () => {});

interface Extra {
  activity?: ReadonlyMap<string, ChatActivity>;
  pending?: PendingCreation[];
  decisions?: ReadonlyMap<string, DecisionRead>;
  patch?: (group: ProjectGroup) => ProjectGroup;
  storage?: StorageJson | null;
}

interface Handlers {
  onOpenWorktree: (worktreeId: string) => void;
  onStartSession: (root: {
    workspace_id: string;
    worktree_id: string | null;
  }) => Promise<string | null>;
  onOpenChat: (row: ProjectRow) => void;
  onTrust: () => void;
  onRetry: (pendingId: string) => void;
  onDismiss: (pendingId: string) => void;
  onRaiseLimit?: () => void;
  outsideApi?: OutsideApi;
  onOpenCard?: (card: { vault_id: string; ref: string }) => void;
}

/** What the Projects page does: rows from the roots store, the group from `projectRows`. */
function Harness({
  api,
  folder: shown,
  handlers,
  extra,
}: {
  api: RootsApi;
  folder: WorkspaceJson;
  handlers: Handlers;
  extra: Extra;
}) {
  const roots = useRoots();
  const [group] = projectRows({
    folders: [shown],
    roots,
    activity: extra.activity ?? new Map(),
    pending: extra.pending ?? [],
    decisions: extra.decisions ?? new Map(),
  });
  if (!group) return null;
  return (
    <WorktreeTable
      api={api}
      folder={shown}
      group={extra.patch ? extra.patch(group) : group}
      {...(extra.storage !== undefined ? { storage: extra.storage } : {})}
      {...handlers}
    />
  );
}

function handlersOf(props: {
  start?: () => Promise<string | null>;
  onRaiseLimit?: () => void;
  outsideApi?: OutsideApi;
  onOpenCard?: (card: { vault_id: string; ref: string }) => void;
}) {
  const handlers = {
    onOpenWorktree: vi.fn(),
    onStartSession: vi.fn(props.start ?? (async () => null)),
    onOpenChat: vi.fn(),
    onTrust: vi.fn(),
    onRetry: vi.fn(),
    onDismiss: vi.fn(),
    ...(props.onRaiseLimit ? { onRaiseLimit: props.onRaiseLimit } : {}),
    ...(props.outsideApi ? { outsideApi: props.outsideApi } : {}),
    ...(props.onOpenCard ? { onOpenCard: props.onOpenCard } : {}),
  };
  return handlers;
}

async function setup(
  api: RootsApi,
  props: {
    folder?: WorkspaceJson;
    start?: () => Promise<string | null>;
    onRaiseLimit?: () => void;
    outsideApi?: OutsideApi;
    onOpenCard?: (card: { vault_id: string; ref: string }) => void;
    extra?: Extra;
  } = {},
) {
  const handlers = handlersOf(props);
  render(
    <Harness
      api={api}
      folder={props.folder ?? folder()}
      handlers={handlers}
      extra={props.extra ?? {}}
    />,
  );
  // The Projects store polls the roots; the table only reads them.
  await act(async () => {
    await refreshRoots(api);
  });
  await settle();
  return handlers;
}

const rowOf = (text: string) => {
  const row = screen.getByText(text).closest("tbody");
  if (!row) throw new Error(`no row for ${text}`);
  return within(row);
};
const text = (node: Element) => node.textContent ?? "";
const names = () => [...document.querySelectorAll(".wtable-name")].map(text);
const removeButtons = () => screen.queryAllByRole("button", { name: "Remove worktree…" });
const dialogButton = (name: string) =>
  within(screen.getByRole("alertdialog")).getByRole("button", { name });
const removeFirst = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Remove worktree…" }));
  fireEvent.click(dialogButton("Remove"));
  await settle();
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const decision = (row: WorktreeJson, over: Partial<DecisionJson> = {}): DecisionJson => ({
  worktree_id: row.worktree_id,
  action: "remove",
  reason: "merged",
  idle_since: null,
  eligible_at: null,
  bytes: null,
  ...over,
});
const planOf = (...rows: DecisionJson[]): ReadonlyMap<string, DecisionRead> =>
  new Map([[W, { status: "ok", byWorktree: new Map(rows.map((row) => [row.worktree_id, row])) }]]);

test("the table has its column headers", async () => {
  await setup(stub([worktree({ branch: "viki/a" })]));
  expect(screen.getAllByRole("columnheader").map(text)).toEqual([
    "Stage",
    "Worktree",
    "Branch → base",
    "Git",
    "PR",
    "Size",
    "Action",
  ]);
});

const storageOf = (...rows: Partial<StorageWorktreeJson>[]): StorageJson => ({
  measured_at: null,
  measuring: false,
  work_home: {
    bytes: null,
    complete: false,
    free_bytes: null,
    floor_bytes: 0,
    budget_bytes: null,
    over_budget: false,
  },
  session_temp: { bytes: null, folders: 0 },
  worktrees: rows.map((row) => ({
    worktree_id: "",
    workspace_id: W,
    in_home: true,
    tree_bytes: null,
    scratch_bytes: null,
    measured_at: null,
    state: "pending",
    ...row,
  })),
});

test("the Size column shows the measured tree size, a dash while unmeasured or absent", async () => {
  const a = worktree({ branch: "viki/a" });
  const b = worktree({ branch: "viki/b" });
  const c = worktree({ branch: "viki/c" });
  await setup(stub([a, b, c]), {
    extra: {
      storage: storageOf(
        { worktree_id: a.worktree_id, tree_bytes: 3 * 1024 * 1024, state: "measured" },
        { worktree_id: b.worktree_id, tree_bytes: null, state: "pending" },
      ),
    },
  });
  const size = (branch: string) =>
    text(screen.getByText(branch).closest("tbody")?.querySelector(".wtable-size") as Element);
  expect(size("viki/a")).toBe("3.0 MB");
  expect(size("viki/b")).toBe("—");
  expect(size("viki/c")).toBe("—");
});

test("without a storage read every Size cell is a dash", async () => {
  await setup(stub([worktree({ branch: "viki/a" })]));
  expect(document.querySelectorAll(".wtable-size")).toHaveLength(1);
  expect(text(document.querySelector(".wtable-size") as Element)).toBe("—");
});

test("a row shows its stage word, name, branch from base commit and path", async () => {
  await setup(stub([worktree({ branch: "viki/login", name: "login", path: "C:\\area\\login" })]));
  const row = rowOf("login");
  expect(row.getByText("Idle")).toBeTruthy();
  expect(row.getByText(`viki/login from ${OID.slice(0, 12)}`)).toBeTruthy();
  expect(row.getByText("C:\\area\\login")).toBeTruthy();
  expect(row.queryByText("viki/login")).toBeNull();
});

test("rows of this project only, in the group's order, and a removed worktree is no row", async () => {
  const old = worktree({ branch: "viki/old" });
  const gone = worktree({ branch: "viki/gone", state: "removed" });
  const fresh = worktree({ branch: "viki/fresh" });
  const elsewhere = worktree({ branch: "viki/elsewhere", workspace_id: OTHER });
  await setup(stub([old, gone, fresh, elsewhere]));
  expect(names()).toEqual(["viki/fresh", "viki/old"]);
  expect(screen.queryByText("viki/gone")).toBeNull();
  expect(screen.queryByText("viki/elsewhere")).toBeNull();
});

test("no worktrees says so", async () => {
  await setup(stub());
  expect(screen.getByText("No worktrees yet.")).toBeTruthy();
});

test("a branch name with markup stays text", async () => {
  const evil = "<script>alert(1)</script>";
  await setup(stub([worktree({ branch: evil, path: "<b>p</b>" })]));
  expect(screen.getByText(evil)).toBeTruthy();
  expect(screen.getByText("<b>p</b>")).toBeTruthy();
  expect(document.querySelector("script, b")).toBeNull();
});

test("each state has its word and only a ready row starts a chat", async () => {
  const rows = (["creating", "removing", "kept", "removed"] as const).map((state) =>
    worktree({ state, branch: `viki/${state}` }),
  );
  await setup(stub(rows));
  expect(rowOf("viki/creating").getByText("Setting up")).toBeTruthy();
  expect(rowOf("viki/kept").getByText("Kept: removal did not finish")).toBeTruthy();
  // A removing or removed worktree is no row.
  expect(screen.queryByText("viki/removing")).toBeNull();
  expect(screen.queryByText("viki/removed")).toBeNull();
  expect(screen.queryAllByRole("button", { name: "Start chat" })).toHaveLength(0);
  // A kept row offers Remove again; a setting-up row offers nothing.
  expect(removeButtons()).toHaveLength(1);
  expect(rowOf("viki/kept").getByRole("button", { name: "Remove worktree…" })).toBeTruthy();
  expect(
    rowOf("viki/creating").queryAllByRole("button", { name: /Start chat|Remove/ }),
  ).toHaveLength(0);
});

test("the name opens the worktree's page", async () => {
  const row = worktree({ branch: "viki/open" });
  const { onOpenWorktree } = await setup(stub([row]));
  fireEvent.click(rowOf("viki/open").getByRole("button", { name: "viki/open" }));
  expect(onOpenWorktree).toHaveBeenCalledWith(row.worktree_id);
});

test("the Git column words changes and commits ahead when the row has them", async () => {
  const patch = (group: ProjectGroup): ProjectGroup => ({
    ...group,
    rows: group.rows.map((row, index) => ({
      ...row,
      facts: {
        ...row.facts,
        git: {
          changes: index === 0 ? 2 : 0,
          committable: true,
          ahead: index === 0 ? 3 : 0,
          remote: false,
          fastForward: false,
          base: "main",
        },
      },
    })),
  });
  await setup(stub([worktree({ branch: "viki/a" }), worktree({ branch: "viki/b" })]), {
    extra: { patch },
  });
  expect(rowOf("viki/a").getByText("2 changed ↑3")).toBeTruthy();
  expect(rowOf("viki/b").getByText("clean")).toBeTruthy();
});

test("a change list cut at the cap reads as a floor even mid-merge", async () => {
  const patch = (group: ProjectGroup): ProjectGroup => ({
    ...group,
    rows: group.rows.map((row) => ({
      ...row,
      facts: {
        ...row.facts,
        git: {
          changes: 500,
          committable: false,
          truncated: true,
          operation: "merge",
          ahead: 0,
          remote: false,
          fastForward: false,
          base: "main",
        },
      },
    })),
  });
  await setup(stub([worktree({ branch: "viki/a" })]), { extra: { patch } });
  expect(rowOf("viki/a").getByText("500+ changed")).toBeTruthy();
});

test("Start chat passes both ids and shows a returned refusal beside the button", async () => {
  const row = worktree({ branch: "viki/go" });
  const { onStartSession } = await setup(stub([row]), { start: async () => "too_many_sessions" });
  fireEvent.click(rowOf("viki/go").getByRole("button", { name: "Start chat" }));
  await settle();
  expect(onStartSession).toHaveBeenCalledWith({ workspace_id: W, worktree_id: row.worktree_id });
  expect(rowOf("viki/go").getByRole("alert").textContent).toBe(
    "The most sessions allowed at once are running. Close one, or raise the limit in Settings › Chat.",
  );
  expect(rowOf("viki/go").queryByRole("button", { name: "Change limit" })).toBeNull();
});

test("a too_many_sessions refusal with onRaiseLimit shows Change limit after the alert", async () => {
  const onRaiseLimit = vi.fn();
  await setup(stub([worktree({ branch: "viki/cap" })]), {
    start: async () => "too_many_sessions",
    onRaiseLimit,
  });
  fireEvent.click(rowOf("viki/cap").getByRole("button", { name: "Start chat" }));
  await settle();
  const alert = rowOf("viki/cap").getByRole("alert");
  const button = rowOf("viki/cap").getByRole("button", { name: "Change limit" });
  expect(alert.compareDocumentPosition(button) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  fireEvent.click(button);
  expect(onRaiseLimit).toHaveBeenCalledTimes(1);
});

test("a refusal other than too_many_sessions shows no Change limit button, even with onRaiseLimit", async () => {
  await setup(stub([worktree({ branch: "viki/busy" })]), {
    start: async () => "worktree_in_use",
    onRaiseLimit: vi.fn(),
  });
  fireEvent.click(rowOf("viki/busy").getByRole("button", { name: "Start chat" }));
  await settle();
  expect(rowOf("viki/busy").getByRole("alert").textContent).toBe(
    "A chat, check, preview or terminal is using it. Close it first.",
  );
  expect(rowOf("viki/busy").queryByRole("button", { name: "Change limit" })).toBeNull();
});

test("a started chat shows no refusal", async () => {
  await setup(stub([worktree({ branch: "viki/go" })]));
  fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
  await settle();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a Bot copy's folder refusal on starting a chat has the catalog words", async () => {
  await setup(stub([worktree({ branch: "viki/go" })]), { start: async () => "bot_copy_root" });
  fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
  await settle();
  expect(rowOf("viki/go").getByRole("alert").textContent).toBe(
    "This worktree belongs to a Bot chat. Open that chat instead.",
  );
});

test("a worktree with chats opens one, and a waiting card says Answer in chat", async () => {
  const quiet = worktree({ branch: "viki/quiet" });
  const waiting = worktree({ branch: "viki/waiting" });
  const running = worktree({ branch: "viki/running" });
  const S1 = "00000000-0000-4000-8000-0000000000c1";
  const S2 = "00000000-0000-4000-8000-0000000000c2";
  const S3 = "00000000-0000-4000-8000-0000000000c3";
  const roots = [
    { session_id: S1, workspace_id: W, worktree_id: quiet.worktree_id },
    { session_id: S2, workspace_id: W, worktree_id: waiting.worktree_id },
    { session_id: S3, workspace_id: W, worktree_id: running.worktree_id },
  ];
  const activity = new Map<string, ChatActivity>([
    [S2, "needs"],
    [S3, "working"],
  ]);
  const { onOpenChat } = await setup(stub([quiet, waiting, running], {}, roots), {
    extra: { activity },
  });
  expect(rowOf("viki/waiting").getByText("Needs you")).toBeTruthy();
  expect(rowOf("viki/running").getByText("Working")).toBeTruthy();
  fireEvent.click(rowOf("viki/waiting").getByRole("button", { name: "Answer in chat" }));
  expect(onOpenChat).toHaveBeenLastCalledWith(
    expect.objectContaining({ worktreeId: waiting.worktree_id }),
  );
  fireEvent.click(rowOf("viki/running").getByRole("button", { name: "Open chat" }));
  expect(onOpenChat).toHaveBeenLastCalledWith(
    expect.objectContaining({ worktreeId: running.worktree_id }),
  );
  fireEvent.click(rowOf("viki/quiet").getByRole("button", { name: "Open chat" }));
  expect(onOpenChat).toHaveBeenLastCalledWith(
    expect.objectContaining({ worktreeId: quiet.worktree_id }),
  );
});

test("an untrusted project offers Trust this project and no chat", async () => {
  const { onTrust } = await setup(stub([worktree({ branch: "viki/t" })]), {
    folder: folder("1:2", "restricted"),
  });
  expect(screen.queryByRole("button", { name: "Start chat" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Trust this project" }));
  expect(onTrust).toHaveBeenCalledTimes(1);
});

const pending = (over: Partial<PendingCreation> = {}): PendingCreation => ({
  id: "pending-1",
  workspaceId: W,
  target: { workspaceId: W, policyRevision: 3, rootPhysicalId: "1:2" },
  form: { name: "login" },
  phase: "setting_up",
  error: null,
  ...over,
});

test("a creation still going shows Setting up and no button", async () => {
  await setup(stub(), { extra: { pending: [pending()] } });
  const row = rowOf("login");
  expect(row.getByText("Setting up")).toBeTruthy();
  expect(row.queryAllByRole("button")).toHaveLength(0);
  expect(screen.queryByText("No worktrees yet.")).toBeNull();
});

test("a refused creation says why and offers Retry and Dismiss", async () => {
  const { onRetry, onDismiss } = await setup(stub(), {
    extra: { pending: [pending({ phase: "failed", error: "name_taken" })] },
  });
  const row = rowOf("login");
  expect(row.getByText("Needs you")).toBeTruthy();
  expect(row.getByRole("alert").textContent).toBe(EN["projects.refusal.name_taken"]);
  fireEvent.click(row.getByRole("button", { name: "Retry" }));
  expect(onRetry).toHaveBeenCalledWith("pending-1");
  fireEvent.click(row.getByRole("button", { name: "Dismiss" }));
  expect(onDismiss).toHaveBeenCalledWith("pending-1");
});

test("a creation fetching its base shows the two steps and no Retry", async () => {
  await setup(stub(), {
    extra: {
      pending: [pending({ step: "fetch" })],
      patch: (group) => ({ ...group, base: "origin/main" }),
    },
  });
  const row = rowOf("login");
  expect(row.getByText("Fetch origin/main").closest("li")?.getAttribute("data-state")).toBe(
    "current",
  );
  expect(row.getByText("Create worktree").closest("li")?.getAttribute("data-state")).toBe(
    "waiting",
  );
  expect(row.queryAllByRole("button")).toHaveLength(0);
});

test("a fetched creation shows the fetch done and Create worktree current", async () => {
  await setup(stub(), {
    extra: {
      pending: [pending({ step: "create", fetch: { base: "origin/main", oid: "c".repeat(40) } })],
    },
  });
  const row = rowOf("login");
  expect(row.getByText("Fetch origin/main").closest("li")?.getAttribute("data-state")).toBe("done");
  expect(row.getByText("Create worktree").closest("li")?.getAttribute("data-state")).toBe(
    "current",
  );
});

test("an offline fetch says so once, with Retry and Use last fetched", async () => {
  const oid = "b".repeat(40);
  const { onRetry } = await setup(stub(), {
    extra: {
      pending: [
        pending({
          phase: "failed",
          step: "fetch",
          error: "fetch_offline",
          fetch: { base: "origin/main", oid },
        }),
      ],
    },
  });
  const row = rowOf("Fetch origin/main: offline.");
  expect(row.getAllByRole("button", { name: "Retry" })).toHaveLength(1);
  expect(row.queryByRole("alert")).toBeNull();
  fireEvent.click(row.getByRole("button", { name: "Use last fetched origin/main" }));
  expect(onRetry).toHaveBeenCalledWith("pending-1", { useLast: true });
  fireEvent.click(row.getByRole("button", { name: "Retry" }));
  expect(onRetry).toHaveBeenLastCalledWith("pending-1");
  expect(row.getByRole("button", { name: "Dismiss" })).toBeTruthy();
});

test("an offline fetch before any fetch offers no Use last fetched", async () => {
  await setup(stub(), {
    extra: {
      pending: [
        pending({
          phase: "failed",
          step: "fetch",
          error: "fetch_offline",
          fetch: { base: "origin/main", oid: null },
        }),
      ],
    },
  });
  expect(screen.queryByRole("button", { name: /Use last fetched/ })).toBeNull();
});

test("a create refused after a good fetch shows its refusal, not the steps", async () => {
  await setup(stub(), {
    extra: {
      pending: [
        pending({
          phase: "failed",
          step: "create",
          error: "name_taken",
          fetch: { base: "origin/main", oid: "c".repeat(40) },
        }),
      ],
    },
  });
  const row = rowOf("login");
  expect(row.getByRole("alert").textContent).toBe(EN["projects.refusal.name_taken"]);
  expect(row.queryByText("Fetch origin/main")).toBeNull();
  expect(row.queryByText("Create worktree")).toBeNull();
});

test("a git main button on a row opens the worktree page, as Commit does", async () => {
  const kinds: [string, ProjectRow["action"]][] = [
    ["Fix conflicts in chat", { kind: "fix_conflicts" }],
    ["Update from base", { kind: "update_from_base" }],
    ["Sync", { kind: "sync" }],
    ["Pull", { kind: "pull" }],
    ["Push 2 commits", { kind: "push", count: 2 }],
  ];
  const row = worktree({ branch: "viki/git" });
  for (const [label, action] of kinds) {
    cleanup();
    resetRoots();
    const { onOpenWorktree } = await setup(stub([row]), {
      extra: { patch: (group) => ({ ...group, rows: group.rows.map((r) => ({ ...r, action })) }) },
    });
    fireEvent.click(rowOf("viki/git").getByRole("button", { name: label }));
    expect(onOpenWorktree, label).toHaveBeenCalledTimes(1);
    expect(onOpenWorktree, label).toHaveBeenCalledWith(row.worktree_id);
  }
});

const prPull = (over: Partial<PrPull> = {}): PrFacts => ({
  read: "ok",
  pull: {
    number: 41,
    state: "open",
    draft: false,
    headMatches: true,
    headOid: OID,
    title: "Fix login",
    base: "main",
    checks: "passed",
    review: "approved",
    mergeable: "yes",
    mergeState: "clean",
    url: "https://github.com/o/r/pull/41",
    ...over,
  },
});

/** Every row gets these pull request facts and this main button. */
const withPr =
  (pr: PrFacts | undefined, action?: ProjectRow["action"]) =>
  (group: ProjectGroup): ProjectGroup => ({
    ...group,
    rows: group.rows.map((r) => ({
      ...r,
      facts: { ...r.facts, ...(pr ? { pr } : {}) },
      ...(action ? { action } : {}),
    })),
  });

test("the PR column reads PR #41 with a mark for its checks, or draft, or a dash", async () => {
  const cases: [string, string | null, PrFacts | undefined][] = [
    ["PR #41", "check", prPull()],
    ["PR #41", null, prPull({ noChecks: true })],
    ["PR #41", "close", prPull({ checks: "failed" })],
    ["PR #41", "statusTodo", prPull({ checks: "pending" })],
    ["PR #41 draft", null, prPull({ draft: true })],
    ["—", null, undefined],
    ["—", null, { read: "unread" }],
  ];
  for (const [words, icon, pr] of cases) {
    cleanup();
    resetRoots();
    await setup(stub([worktree({ branch: "viki/pr" })]), { extra: { patch: withPr(pr) } });
    expect(screen.getByRole("columnheader", { name: "PR" })).toBeTruthy();
    // The Size column also shows a dash here, so a dash is found once for each column.
    const found = rowOf("viki/pr").getAllByText(words);
    expect(found.length, words).toBeGreaterThan(0);
    if (words.startsWith("PR")) {
      expect(found[0]?.querySelector(".ico")?.getAttribute("data-icon") ?? null, words).toBe(icon);
    }
  }
});

test("a pull request main button opens the worktree page; a waiting kind is text", async () => {
  const kinds: [string, ProjectRow["action"]][] = [
    [
      "Publish draft PR",
      { kind: "publish", via: "gh", branch: "viki/pr", base: "main", title: "T" },
    ],
    ["Open draft PR", { kind: "open_draft", via: "gh", branch: "b", base: "m", title: "T" }],
    ["Mark ready for review", { kind: "mark_ready", number: 41 }],
    ["Merge #41", { kind: "merge", number: 41, headOid: OID }],
    ["Send failures to chat", { kind: "send_failures", number: 41 }],
    ["Send review to chat", { kind: "send_review", number: 41 }],
    ["Remove worktree", { kind: "remove_worktree" }],
  ];
  const row = worktree({ branch: "viki/pr" });
  for (const [label, action] of kinds) {
    cleanup();
    resetRoots();
    const { onOpenWorktree } = await setup(stub([row]), {
      extra: { patch: withPr(prPull(), action) },
    });
    fireEvent.click(rowOf("viki/pr").getByRole("button", { name: label }));
    expect(onOpenWorktree, label).toHaveBeenCalledWith(row.worktree_id);
  }
  for (const [label, action] of [
    ["Waiting for checks", { kind: "waiting_checks" }],
    ["Waiting for review", { kind: "waiting_review" }],
  ] as const) {
    cleanup();
    resetRoots();
    await setup(stub([row]), { extra: { patch: withPr(prPull(), action) } });
    expect(rowOf("viki/pr").getByText(label)).toBeTruthy();
    expect(rowOf("viki/pr").queryByRole("button", { name: label })).toBeNull();
  }
});

test("the Git column adds commits behind, and says when git could not be read", async () => {
  const patch = (group: ProjectGroup): ProjectGroup => ({
    ...group,
    rows: group.rows.map((row, index) =>
      index === 0
        ? {
            ...row,
            facts: {
              ...row.facts,
              git: {
                changes: 2,
                committable: true,
                ahead: 3,
                behind: 1,
                remote: false,
                fastForward: false,
                base: "origin/main",
              },
            },
          }
        : { ...row, gitUnknown: true },
    ),
  });
  await setup(stub([worktree({ branch: "viki/a" }), worktree({ branch: "viki/b" })]), {
    extra: { patch },
  });
  expect(rowOf("viki/a").getByText("2 changed ↑3 ↓1")).toBeTruthy();
  expect(rowOf("viki/b").getByText("Git status unknown.")).toBeTruthy();
});

test("the Branch column names the base, not a commit", async () => {
  await setup(stub([worktree({ branch: "viki/a" })]), {
    extra: { patch: (group) => ({ ...group, base: "origin/main" }) },
  });
  expect(rowOf("viki/a").getByText("viki/a → origin/main")).toBeTruthy();
});

const keptDecision = (row: WorktreeJson) => decision(row, { action: "archive", reason: "dirty" });

/** Clean up asks first: press the row's button, then answer the card. */
const cleanUpRow = async (branch?: string) => {
  const scope = branch === undefined ? screen : rowOf(branch);
  fireEvent.click(scope.getByRole("button", { name: "Clean up" }));
  fireEvent.click(dialogButton("Clean up"));
  await settle();
};

test("Clean up asks first, naming the worktree, its branch and the ignored files", async () => {
  const row = worktree({ branch: "viki/merged" });
  const done = vi.fn().mockResolvedValue(decision(row));
  await setup(stub([row], { done }), { extra: { decisions: planOf(decision(row)) } });
  fireEvent.click(rowOf("viki/merged").getByRole("button", { name: "Clean up" }));
  const card = screen.getByRole("alertdialog");
  expect(card.getAttribute("aria-label")).toBe("Clean up viki/merged?");
  expect(text(card)).toContain(
    "Whether its work is merged has not been checked. This deletes the worktree's folder, including git-ignored files such as .env and build output. Its scratch folder, if it has one, is deleted too and is never archived. If it proves merged and has no uncommitted changes, VIKI Agent tries to delete the local branch viki/merged. Otherwise it archives the work and keeps the branch.",
  );
  expect(document.activeElement).toBe(dialogButton("Cancel"));
  fireEvent.click(dialogButton("Cancel"));
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(done).not.toHaveBeenCalled();
});

test("a merged worktree offers Clean up, which finishes it and says so", async () => {
  const row = worktree({ branch: "viki/merged" });
  const done = vi.fn().mockResolvedValue(decision(row));
  const api = stub([row], { done });
  await setup(api, { extra: { decisions: planOf(decision(row)) } });
  expect(rowOf("viki/merged").getByText("Merged")).toBeTruthy();
  const reads = vi.mocked(api.worktrees).mock.calls.length;
  await cleanUpRow("viki/merged");
  expect(done).toHaveBeenCalledWith(row.worktree_id, expect.any(AbortSignal));
  expect(screen.getByRole("status").textContent).toBe(
    "The worktree and its ignored files are removed. Its scratch folder, if it had one, is deleted too, unless a program still had it open.",
  );
  expect(vi.mocked(api.worktrees).mock.calls.length).toBeGreaterThan(reads);
});

test("Clean up that archives says the work is archived, its branch kept and ignored files deleted", async () => {
  const row = worktree({ branch: "viki/arch" });
  const done = vi.fn().mockResolvedValue(keptDecision(row));
  await setup(stub([row], { done }), { extra: { decisions: planOf(decision(row)) } });
  await cleanUpRow();
  expect(screen.getByRole("status").textContent).toBe(
    "Its work is archived and its branch is kept. Ignored files were deleted, and so was its scratch folder, if it had one, unless a program still had it open.",
  );
});

test("Clean up that keeps the tree for a protected folder inside says how to go on", async () => {
  const row = worktree({ branch: "viki/vaulted" });
  const done = vi
    .fn()
    .mockResolvedValue(decision(row, { action: "keep", reason: "protected_inside" }));
  await setup(stub([row], { done }), { extra: { decisions: planOf(decision(row)) } });
  await cleanUpRow();
  expect(screen.getByRole("status").textContent).toBe(
    "Kept the worktree: a protected folder, such as a vault, is inside it. Move that folder out of the worktree, then try again.",
  );
});

test("a missing worktree offers Remove from list, which calls done", async () => {
  const row = worktree({ branch: "viki/lost" });
  const done = vi.fn().mockResolvedValue(decision(row, { reason: "missing" }));
  await setup(stub([row], { done }), {
    extra: { decisions: planOf(decision(row, { reason: "missing", action: "remove" })) },
  });
  expect(rowOf("viki/lost").getByText("Missing")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove from list" }));
  await settle();
  expect(done).toHaveBeenCalledWith(row.worktree_id, expect.any(AbortSignal));
});

test.each([
  ["dirty", "It has uncommitted changes."],
  ["pr_open", "Its pull request is still open."],
  ["recent", "Changed recently."],
  ["pinned", "Pinned to keep"],
  [
    "adopted",
    "You adopted this worktree, so VIKI doesn't clean it up. Use Remove worktree instead.",
  ],
  ["surprise", "That did not work. Try again."],
])("a kept worktree refused with %s shows its words in the row", async (code, words) => {
  const row = worktree({ branch: "viki/kept" });
  const done = vi.fn().mockRejectedValue(new RootsApiError(code));
  await setup(stub([row], { done }), { extra: { decisions: planOf(decision(row)) } });
  await cleanUpRow();
  expect(rowOf("viki/kept").getByRole("alert").textContent).toBe(words);
  // Still offered, so it can be tried again.
  expect(screen.getByRole("button", { name: "Clean up" })).toBeTruthy();
});

test("without the client's done there is no Clean up button", async () => {
  const row = worktree({ branch: "viki/nodone" });
  await setup(stub([row]), { extra: { decisions: planOf(decision(row)) } });
  expect(rowOf("viki/nodone").getByText("Merged")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Clean up" })).toBeNull();
});

test("a cancelled confirm calls nothing", async () => {
  const api = stub([worktree({ branch: "viki/keep" })]);
  await setup(api);
  fireEvent.click(screen.getByRole("button", { name: "Remove worktree…" }));
  expect(document.activeElement).toBe(dialogButton("Cancel"));
  fireEvent.click(dialogButton("Cancel"));
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(api.remove).not.toHaveBeenCalled();
});

test("remove asks, then shows the kept outcome", async () => {
  const row = worktree({ branch: "viki/dirty" });
  const api = stub([row], {
    remove: vi
      .fn()
      .mockResolvedValue({ worktree: row, outcome: "kept", reason: "dirty", changes: 3 }),
  });
  await setup(api);
  fireEvent.click(screen.getByRole("button", { name: "Remove worktree…" }));
  expect(text(screen.getByRole("alertdialog"))).toContain(
    "This deletes the worktree's folder, including ignored files such as build output. Its scratch folder, if it has one, is deleted too. The branch viki/dirty and its commits stay.",
  );
  fireEvent.click(dialogButton("Remove"));
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(api.remove).toHaveBeenCalledWith(row.worktree_id, {
    policy_revision: 3,
    root_physical_id: "1:2",
  });
  expect(api.remove).toHaveBeenCalledTimes(1);
  const status = screen.getByRole("status");
  expect(status.textContent).toBe(
    "Not removed: 3 changed or new files. Commit or discard them first.",
  );
  expect(status.getAttribute("aria-live")).toBe("polite");
  // The row stays, so Remove is offered again.
  expect(rowOf("viki/dirty").getByText("Idle")).toBeTruthy();
});

test("a removed outcome drops the row and names the kept branch", async () => {
  const row = worktree({ branch: "viki/done" });
  const api = stub([row], {
    remove: vi.fn().mockImplementation(async () => {
      row.state = "removed";
      return { worktree: { ...row }, outcome: "removed", reason: null, changes: null };
    }),
  });
  await setup(api);
  await removeFirst();
  expect(screen.getByRole("status").textContent).toBe(
    "Removed the worktree, and its scratch folder, if it had one, unless a program still had it open. The branch viki/done stays.",
  );
  expect(screen.queryByText("viki/done")).toBeNull();
  expect(removeButtons()).toHaveLength(0);
});

const keptRemoval = (reason: string, changes: number | null = null, more = {}) => {
  const row = worktree({ branch: "viki/k" });
  const kept = { worktree: { ...row, state: "kept" }, outcome: "kept", reason, changes, ...more };
  return stub([row], { remove: vi.fn().mockResolvedValue(kept) });
};

test("a kept outcome with reason unknown_state says Git did not remove it", async () => {
  await setup(keptRemoval("unknown_state"));
  await removeFirst();
  expect(screen.getByRole("status").textContent).toBe(
    "Git did not remove the worktree. Check its folder, then try again.",
  );
});

test("a kept outcome with reason git_refused also names the way out of an occupied path", async () => {
  await setup(keptRemoval("git_refused", 0));
  await removeFirst();
  expect(screen.getByRole("status").textContent).toBe(
    "Git did not remove the worktree. Check its folder, then try again. If another folder stands at the worktree's path, delete that folder, then remove again.",
  );
});

test.each([
  [
    "hidden_changes",
    "Some files may hold changes Git doesn't show: they are marked assume-unchanged or skip-worktree, or were edited with the same size and time.",
  ],
  ["worktree_refs", "It holds Git state only this worktree has, such as a bisect or rebase."],
  ["in_progress", "A merge, rebase, cherry-pick or revert is in progress."],
  ["unpushed", "It has commits on no other branch or remote."],
])("a kept outcome with reason %s says why in the catalog's words", async (reason, why) => {
  await setup(keptRemoval(reason));
  await removeFirst();
  expect(screen.getByRole("status").textContent).toBe(`Kept the worktree. ${why}`);
});

const HALF_DONE =
  "VIKI Agent stopped while it restored or cleaned up this worktree. Its earlier work is saved in an archive. Copy out anything newer, delete the folder, then select Remove. After that you can restore the archive.";

test("a kept outcome with reason has_archive names the archive, never commit or discard", async () => {
  await setup(keptRemoval("has_archive", 3));
  await removeFirst();
  expect(screen.getByRole("status").textContent).toBe(HALF_DONE);
});

test("a kept worktree whose work is in an archive says so in its row", async () => {
  const half = worktree({ branch: "viki/half", state: "kept", has_archive: true });
  await setup(stub([half, worktree({ branch: "viki/stuck", state: "kept" })]));
  expect(rowOf("viki/half").getByText("Kept: its work is in an archive")).toBeTruthy();
  expect(rowOf("viki/half").getByText(HALF_DONE)).toBeTruthy();
  expect(rowOf("viki/stuck").getByText("Kept: removal did not finish")).toBeTruthy();
  expect(rowOf("viki/stuck").queryByText(HALF_DONE)).toBeNull();
});

test("a kept outcome with reason trash_left warns that the folder beside it may hold the only copy", async () => {
  await setup(keptRemoval("trash_left"));
  await removeFirst();
  expect(screen.getByRole("status").textContent).toBe(
    "Kept the worktree. A folder from an earlier removal is still beside it (.trash-…), and it may hold files that exist nowhere else. Move out anything you need, delete the folder, then remove again.",
  );
});

test("a kept outcome with reason protected_inside says to move the protected folder out", async () => {
  await setup(keptRemoval("protected_inside"));
  await removeFirst();
  expect(screen.getByRole("status").textContent).toBe(
    "Kept the worktree: a protected folder, such as a vault, is inside it. Move that folder out of the worktree, then try again.",
  );
});

test("a kept outcome with reason embedded_repo names the folder to move or delete", async () => {
  await setup(keptRemoval("embedded_repo", null, { repository: "build/lib" }));
  await removeFirst();
  expect(screen.getByRole("status").textContent).toBe(
    "Kept the worktree: the ignored folder build/lib holds another Git repository, and its commits may exist nowhere else. Move or delete that folder, then remove again.",
  );
});

test("an adopt refused because the worktree changed says to look again", async () => {
  expect(refusalText("adopt_changed")).toBe(
    "The worktree changed since you chose it. Look at it again, then adopt it.",
  );
});

test("a draft project that was changed since the pick reads as the picker's line", () => {
  expect(refusalText("untrusted")).toBe("Project changed. Choose again.");
});

const REFUSALS: [string, string][] = [
  ["invalid_branch", "Branch names can use letters, numbers, and . _ - / (up to 100 characters)."],
  ["branch_exists", "A branch with that name already exists."],
  ["no_commits", "This folder has no commit yet."],
  ["worktree_limit", "VIKI Agent keeps at most 32 worktrees. Remove one first."],
  ["worktree_in_use", "A chat, check, preview or terminal is using it. Close it first."],
  ["trust_required", "Trust this project first."],
  ["workspace_changed", "This folder changed. Reopen the project and try again."],
  ["root_unavailable", "This folder changed. Reopen the project and try again."],
  ["not_repository", "Worktrees need the repository's top folder."],
  ["not_repository_root", "Worktrees need the repository's top folder."],
  ["worktree_not_ready", "This worktree is not ready."],
  ["vault_locked", "The folder is busy. Try again in a moment."],
  ["git_unavailable", "Git could not do this. Try again later."],
  ["git_failed", "Git could not do this. Try again later."],
  ["git_common_unavailable", "Git could not do this. Try again later."],
  ["unsupported_filesystem", "This folder's drive doesn't support worktrees from VIKI Agent."],
  ["session_exists", "That did not work. Try again."],
  ["unavailable", "That did not work. Try again."],
];

test.each(REFUSALS)(
  "a remove refused with %s says its words in the live region",
  async (code, words) => {
    const api = stub([worktree({ branch: "viki/busy" })], {
      remove: vi.fn().mockRejectedValue(new RootsApiError(code)),
    });
    await setup(api);
    await removeFirst();
    expect(screen.getByRole("status").textContent).toBe(words);
  },
);

const NO_ANSWER =
  "The answer did not arrive. The worktree may already be removed or archived; the list shows what is there now.";

test.each([
  ["a time limit", new DOMException("aborted", "AbortError")],
  ["a lost connection", new TypeError("network")],
])("a remove whose answer never came (%s) says so and reads the list again", async (_, error) => {
  const api = stub([worktree({ branch: "viki/x" })], { remove: vi.fn().mockRejectedValue(error) });
  await setup(api);
  const reads = vi.mocked(api.worktrees).mock.calls.length;
  await removeFirst();
  expect(screen.getByRole("status").textContent).toBe(NO_ANSWER);
  expect(vi.mocked(api.worktrees).mock.calls.length).toBeGreaterThan(reads);
});

test("a Clean up whose answer never came says so and reads the worktrees and archives again", async () => {
  const row = worktree({ branch: "viki/merged" });
  const done = vi.fn().mockRejectedValue(new DOMException("aborted", "AbortError"));
  const api = stub([row], { done });
  await setup(api, { extra: { decisions: planOf(decision(row)) } });
  const reads = vi.mocked(api.worktrees).mock.calls.length;
  const archives = vi.mocked(api.archives).mock.calls.length;
  await cleanUpRow();
  expect(screen.getByRole("status").textContent).toBe(NO_ANSWER);
  expect(rowOf("viki/merged").queryByRole("alert")).toBeNull();
  expect(vi.mocked(api.worktrees).mock.calls.length).toBeGreaterThan(reads);
  expect(vi.mocked(api.archives).mock.calls.length).toBeGreaterThan(archives);
});

test("a refresh runs after each action and is aborted on unmount", async () => {
  const row = worktree({ branch: "viki/r" });
  const signals: (AbortSignal | undefined)[] = [];
  const api = stub([row], {
    remove: vi
      .fn()
      .mockResolvedValue({ worktree: row, outcome: "kept", reason: "dirty", changes: 1 }),
  });
  (api.worktrees as ReturnType<typeof vi.fn>).mockImplementation(async (signal?: AbortSignal) => {
    signals.push(signal);
    return { worktrees: [row], truncated: false };
  });
  await setup(api);
  signals.length = 0;
  await removeFirst();
  expect(signals).toHaveLength(1);
  cleanup();
  expect(signals.every((signal) => signal?.aborted)).toBe(true);
});

test("a project without a physical id disables Remove, Move in and Restore and says why", async () => {
  const adopted = worktree({ branch: "feat/a", origin: "adopted" });
  const gone = worktree({ branch: "viki/gone", state: "removed" });
  const api = stub([adopted, gone], {
    archives: vi.fn().mockResolvedValue({
      enabled: true,
      archives: [{ worktree_id: gone.worktree_id, oid: OID, archived_at: "2026-10-20T00:00:00Z" }],
    }),
  });
  await setup(api, { folder: folder(null), outsideApi: moveStub() });
  expect(
    (screen.getByRole("button", { name: "Remove worktree…" }) as HTMLButtonElement).disabled,
  ).toBe(true);
  expect((screen.getByRole("button", { name: "Move in" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(
    (screen.getByRole("button", { name: /^Restore worktree archived / }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  expect(screen.getByText("This folder can't be changed now.")).toBeTruthy();
});

const archive = (over: Partial<ArchiveJson> = {}): ArchiveJson => ({
  worktree_id: "00000000-0000-4000-8000-0000000000a1",
  oid: OID,
  archived_at: "2026-10-20T00:00:00Z",
  ...over,
});
const A1 = "00000000-0000-4000-8000-0000000000c1";
const A2 = "00000000-0000-4000-8000-0000000000c2";
const date = (iso: string) => new Date(iso).toLocaleString();
const SECTION = { name: "Archived worktrees" };

test("a removed worktree is no row and its archive is listed by date with Restore", async () => {
  const gone = worktree({ branch: "viki/gone", state: "removed" });
  const bare = worktree({ branch: "viki/bare", state: "removed" });
  const live = worktree({ branch: "viki/live" });
  const api = stub([gone, bare, live], {
    archives: vi
      .fn()
      .mockResolvedValue({ enabled: true, archives: [archive({ worktree_id: gone.worktree_id })] }),
  });
  await setup(api);
  expect(api.archives).toHaveBeenCalledWith(W, expect.anything());
  // On by default: the full cleanup sentence shows while an archive exists.
  expect(screen.getByText(/^Idle worktrees are archived and removed/)).toBeTruthy();
  expect(screen.queryByText("viki/gone")).toBeNull();
  expect(screen.queryByText("viki/bare")).toBeNull();
  const section = within(screen.getByRole("region", SECTION));
  expect(section.getByText(`Archived ${date("2026-10-20T00:00:00Z")}`)).toBeTruthy();
  expect(section.getAllByRole("button")).toHaveLength(1);
  expect(rowOf("viki/live").queryByRole("button", { name: /Restore/ })).toBeNull();
});

test("the cleanup sentence turns off when the setting is off", async () => {
  const api = stub([], { archives: vi.fn().mockResolvedValue({ enabled: false, archives: [] }) });
  await setup(api);
  expect(screen.getByText(EN["worktrees.cleanup.off"])).toBeTruthy();
});

test("a rejecting archives read shows neither cleanup sentence nor an archive", async () => {
  const gone = worktree({ branch: "viki/none", state: "removed" });
  const api = stub([gone], {
    archives: vi.fn().mockRejectedValue(new RootsApiError("unavailable")),
  });
  await setup(api);
  expect(screen.queryByText(/^Idle worktrees are archived and removed/)).toBeNull();
  expect(screen.queryByText(EN["worktrees.cleanup.off"])).toBeNull();
  expect(screen.queryByRole("region", SECTION)).toBeNull();
  expect(screen.queryByText(/^Archived /)).toBeNull();
});

test("Restore sends both identity fields with no confirm, then the worktree is a row", async () => {
  const gone = worktree({ branch: "viki/r", state: "removed" });
  const api = stub([gone], {
    archives: vi
      .fn()
      .mockResolvedValue({ enabled: true, archives: [archive({ worktree_id: gone.worktree_id })] }),
    restore: vi.fn().mockImplementation(async () => {
      gone.state = "ready";
      return { ...gone };
    }),
  });
  await setup(api);
  fireEvent.click(screen.getByRole("button", { name: /^Restore worktree archived / }));
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(api.restore).toHaveBeenCalledWith(gone.worktree_id, {
    policy_revision: 3,
    root_physical_id: "1:2",
  });
  expect(screen.getByRole("status").textContent).toBe(
    "Restored the worktree with its uncommitted changes.",
  );
  expect(rowOf("viki/r").getByText("Idle")).toBeTruthy();
  // An archive a listed row already shows is not listed twice.
  expect(screen.queryByRole("region", SECTION)).toBeNull();
});

test("archives show with an empty active list, by date, and never by id", async () => {
  const api = stub([], {
    archives: vi.fn().mockResolvedValue({
      enabled: true,
      archives: [
        archive({ worktree_id: A1, archived_at: "2026-10-01T00:00:00Z" }),
        archive({ worktree_id: A2, archived_at: "2026-10-20T00:00:00Z" }),
      ],
    }),
  });
  await setup(api);
  const section = within(screen.getByRole("region", SECTION));
  expect(section.getByRole("heading", SECTION)).toBeTruthy();
  expect(section.getByText(/Restore recreates the worktree on its branch/)).toBeTruthy();
  expect(section.getByText(/untracked files/)).toBeTruthy();
  expect(section.getByText(/Git-ignored files/)).toBeTruthy();
  const buttons = section.getAllByRole("button");
  // Newest first, each named by its date.
  expect(buttons.map((button) => button.getAttribute("aria-label"))).toEqual([
    `Restore worktree archived ${date("2026-10-20T00:00:00Z")}`,
    `Restore worktree archived ${date("2026-10-01T00:00:00Z")}`,
  ]);
  expect(section.getByText(`Archived ${date("2026-10-20T00:00:00Z")}`)).toBeTruthy();
  expect(text(screen.getByRole("region", SECTION))).not.toMatch(/0000000/);
  expect(screen.getByText(/^Idle worktrees are archived and removed/)).toBeTruthy();
});

test("an archive names its branch as text and in the Restore button", async () => {
  const branch = "topic/<example>";
  const api = stub([], {
    archives: vi.fn().mockResolvedValue({ enabled: true, archives: [archive({ branch })] }),
  });
  await setup(api);
  const region = screen.getByRole("region", SECTION);
  expect(within(region).getByText(branch)).toBeTruthy();
  expect(region.querySelector("example")).toBeNull();
  expect(
    within(region).getByRole("button", {
      name: `Restore worktree on ${branch} archived ${date("2026-10-20T00:00:00Z")}`,
    }),
  ).toBeTruthy();
});

test("same-time archives have distinct visible dates and Restore labels without exposing ids", async () => {
  const api = stub([], {
    archives: vi.fn().mockResolvedValue({
      enabled: true,
      archives: [archive({ worktree_id: A1 }), archive({ worktree_id: A2 })],
    }),
    restore: vi.fn().mockRejectedValue(new RootsApiError("branch_in_use")),
  });
  await setup(api);
  const region = screen.getByRole("region", SECTION);
  const stamp = date("2026-10-20T00:00:00Z");
  for (const n of [1, 2]) {
    const label = `${stamp} (${n} of 2)`;
    const item = within(region).getByText(`Archived ${label}`).closest("li");
    const button = within(item as HTMLElement).getByRole("button", {
      name: `Restore worktree archived ${label}`,
    });
    if (n === 2) fireEvent.click(button);
  }
  await settle();
  expect(api.restore).toHaveBeenCalledWith(A2, { policy_revision: 3, root_physical_id: "1:2" });
  for (const id of [A1, A2, OID]) expect(region.innerHTML).not.toContain(id);
});

test("no section without archives or with a failed read", async () => {
  await setup(stub());
  expect(screen.queryByRole("region", SECTION)).toBeNull();
  cleanup();
  await setup(stub([], { archives: vi.fn().mockRejectedValue(new RootsApiError("unavailable")) }));
  expect(screen.queryByRole("region", SECTION)).toBeNull();
});

test("an archive with cleanup off still lists and restores", async () => {
  const api = stub([], {
    archives: vi
      .fn()
      .mockResolvedValue({ enabled: false, archives: [archive({ worktree_id: A1 })] }),
  });
  await setup(api);
  expect(screen.getAllByRole("button", { name: /^Restore worktree archived / })).toHaveLength(1);
});

test("an archive a listed worktree already shows is not listed twice", async () => {
  const row = worktree({ branch: "viki/shown" });
  const api = stub([row], {
    archives: vi.fn().mockResolvedValue({
      enabled: true,
      archives: [archive({ worktree_id: row.worktree_id }), archive({ worktree_id: A1 })],
    }),
  });
  await setup(api);
  expect(screen.getAllByRole("button", { name: /^Restore worktree archived / })).toHaveLength(1);
});

test("restoring an archive sends its worktree id and identity, then reads archives and roots again", async () => {
  const restored = worktree({ branch: "viki/back", workspace_id: W });
  const archives = vi
    .fn()
    .mockResolvedValueOnce({ enabled: true, archives: [archive({ worktree_id: A1 })] })
    .mockResolvedValue({ enabled: true, archives: [] });
  const held: WorktreeJson[] = [];
  const api = stub(held, {
    archives,
    restore: vi.fn().mockImplementation(async () => {
      held.unshift(restored);
      return restored;
    }),
  });
  await setup(api);
  const roots = vi.mocked(api.worktrees).mock.calls.length;
  fireEvent.click(screen.getByRole("button", { name: /^Restore worktree archived / }));
  await settle();
  expect(api.restore).toHaveBeenCalledTimes(1);
  expect(api.restore).toHaveBeenCalledWith(A1, { policy_revision: 3, root_physical_id: "1:2" });
  expect(screen.getByRole("status").textContent).toBe(
    "Restored the worktree with its uncommitted changes.",
  );
  expect(rowOf("viki/back").getByText("Idle")).toBeTruthy();
  expect(archives).toHaveBeenCalledTimes(2);
  expect(vi.mocked(api.worktrees).mock.calls.length).toBeGreaterThan(roots);
  expect(screen.queryByRole("region", SECTION)).toBeNull();
});

test("a restored copy that no Bot uses is not labelled as a Bot's", async () => {
  const restored = worktree({ branch: "viki/former" });
  const api = stub([restored], {
    archives: vi
      .fn()
      .mockResolvedValue({ enabled: true, archives: [archive({ worktree_id: A1 })] }),
    restore: vi.fn().mockResolvedValue(restored),
  });
  await setup(api);
  fireEvent.click(screen.getByRole("button", { name: /^Restore worktree archived / }));
  await settle();
  expect(text(screen.getByText("viki/former").closest("tbody") as HTMLElement)).not.toMatch(
    /Bot (thread )?copy|Released/,
  );
  expect(rowOf("viki/former").getByRole("button", { name: "Start chat" })).toBeTruthy();
});

test.each([
  ["no_archive", "This worktree has no archive to restore."],
  [
    "home_changed",
    "This worktree was archived from another work home. Set Work home back in Settings › General, restore it, then change it again.",
  ],
  ["branch_moved", "Its branch has moved since the archive. Restore it with Git by hand."],
  ["branch_in_use", "Its branch is checked out in another worktree."],
  [
    "branch_exists",
    "Another branch is in the way: it has the same name as this worktree's branch, or the two names can't both exist (like feat and feat/b). Rename or delete that branch with Git, then restore.",
  ],
  ["worktree_limit", EN["worktrees.refusal.restore_limit"]],
  ["denied_location", EN["worktrees.outside.refusal.denied_location"]],
  ["low_disk", EN["projects.refusal.low_disk"]],
  ["work_home_unusable", EN["projects.refusal.work_home_unusable"]],
  ["unavailable", "That did not work. Try again."],
])(
  "an archive restore refused with %s says its words beside that archive only",
  async (code, words) => {
    const api = stub([], {
      archives: vi.fn().mockResolvedValue({
        enabled: true,
        archives: [
          archive({ worktree_id: A1 }),
          archive({ worktree_id: A2, archived_at: "2026-10-01T00:00:00Z" }),
        ],
      }),
      restore: vi.fn().mockRejectedValue(new RootsApiError(code)),
    });
    await setup(api);
    fireEvent.click(
      screen.getByRole("button", {
        name: `Restore worktree archived ${date("2026-10-20T00:00:00Z")}`,
      }),
    );
    await settle();
    const alerts = screen.getAllByRole("alert");
    expect(alerts.map(text)).toEqual([words]);
    expect(alerts[0]?.closest("li")?.textContent).toContain(date("2026-10-20T00:00:00Z"));
    // Still offered, still named by its date.
    expect(screen.getAllByRole("button", { name: /^Restore worktree archived / })).toHaveLength(2);
  },
);

test("a restore whose answer was lost says it may have finished", async () => {
  const api = stub([], {
    archives: vi
      .fn()
      .mockResolvedValue({ enabled: true, archives: [archive({ worktree_id: A1 })] }),
    restore: vi.fn().mockRejectedValue(new TypeError("Failed to fetch")),
  });
  await setup(api);
  fireEvent.click(screen.getByRole("button", { name: /^Restore worktree archived / }));
  await settle();
  expect(screen.getByRole("alert").textContent).toBe(EN["projects.table.no_answer"]);
});

test("only one restore runs at a time", async () => {
  const pendingRestore = deferred<WorktreeJson>();
  const api = stub([], {
    archives: vi.fn().mockResolvedValue({
      enabled: true,
      archives: [
        archive({ worktree_id: A1 }),
        archive({ worktree_id: A2, archived_at: "2026-10-01T00:00:00Z" }),
      ],
    }),
    restore: vi.fn().mockReturnValue(pendingRestore.promise),
  });
  await setup(api);
  const [first, second] = screen.getAllByRole("button", {
    name: /^Restore worktree archived /,
  });
  fireEvent.click(first as HTMLElement);
  await settle();
  expect(text(first as HTMLElement)).toBe("Restoring…");
  expect((second as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(second as HTMLElement);
  expect(api.restore).toHaveBeenCalledTimes(1);
  await act(async () => pendingRestore.reject(new RootsApiError("no_archive")));
});

test("an archives read that finishes after a newer one does not replace it", async () => {
  const slow = deferred<{ enabled: boolean; archives: ArchiveJson[] }>();
  const archives = vi
    .fn()
    .mockReturnValueOnce(slow.promise)
    .mockResolvedValue({ enabled: true, archives: [] });
  await setup(settingsStub({ archives }, [live()]));
  await refuseViaRemove();
  fireEvent.click(confirmButton());
  await settle();
  fireEvent.click(dialogButton("Confirm the current settings"));
  await settle();
  expect(archives).toHaveBeenCalledTimes(2);
  await act(async () => slow.resolve({ enabled: true, archives: [archive({ worktree_id: A1 })] }));
  expect(screen.queryByRole("region", SECTION)).toBeNull();
});

test("the archives read is aborted on unmount", async () => {
  const signals: (AbortSignal | undefined)[] = [];
  const api = stub([], {
    archives: vi.fn().mockImplementation(async (_w: string, signal?: AbortSignal) => {
      signals.push(signal);
      return { enabled: true, archives: [] };
    }),
  });
  await setup(api);
  expect(signals).toHaveLength(1);
  cleanup();
  expect(signals[0]?.aborted).toBe(true);
});

test("an archive date is text even beside markup in a listed branch", async () => {
  const evil = "<script>alert(1)</script>";
  const api = stub([worktree({ branch: evil })], {
    archives: vi
      .fn()
      .mockResolvedValue({ enabled: true, archives: [archive({ worktree_id: A1 })] }),
  });
  await setup(api);
  expect(screen.getByText(evil)).toBeTruthy();
  expect(document.querySelector("script")).toBeNull();
});

const botCopy = (over: Partial<NonNullable<WorktreeJson["bot_copy"]>> = {}) => ({
  kind: "session" as const,
  bot_name: "Ada",
  title: "Fix tests",
  released: false,
  ...over,
});

test.each([
  ["session", botCopy(), "Bot worktree: Ada · Fix tests"],
  ["task", botCopy({ kind: "task", title: null }), "Bot worktree: Ada"],
  ["thread", botCopy({ kind: "thread", title: "Review plan" }), "Bot thread copy: Review plan"],
])("a %s copy names its Bot or thread, hides Start chat and says why", async (_, bot, words) => {
  const row = worktree({ branch: "viki/bot", bot_copy: bot });
  const plain = worktree({ branch: "viki/plain" });
  await setup(stub([row, plain]));
  const botRow = rowOf("viki/bot");
  expect(botRow.getByText(words)).toBeTruthy();
  expect(botRow.queryByRole("button", { name: "Start chat" })).toBeNull();
  expect(botRow.getByRole("button", { name: "Remove worktree…" })).toBeTruthy();
  expect(botRow.queryByText("Released")).toBeNull();
  expect(rowOf("viki/plain").getByRole("button", { name: "Start chat" })).toBeTruthy();
  expect(rowOf("viki/plain").queryByText(/^Bot (thread )?copy/)).toBeNull();
});

test("a released copy says Released and still offers no chat", async () => {
  await setup(stub([worktree({ branch: "viki/rel", bot_copy: botCopy({ released: true }) })]));
  expect(rowOf("viki/rel").getByText("Released")).toBeTruthy();
  expect(rowOf("viki/rel").queryByRole("button", { name: "Start chat" })).toBeNull();
});

test("an unknown Bot or thread name shows no label and never the id", async () => {
  const rows = [
    worktree({ branch: "viki/nobot", bot_copy: botCopy({ bot_name: null }) }),
    worktree({ branch: "viki/notitle", bot_copy: botCopy({ kind: "thread", title: null }) }),
  ];
  await setup(stub(rows));
  for (const row of rows) {
    const body = screen.getByText(row.branch).closest("tbody") as HTMLElement;
    expect(text(body)).not.toMatch(/Bot (thread )?copy/);
    expect(text(body)).not.toContain(row.worktree_id);
    expect(within(body).queryByRole("button", { name: "Start chat" })).toBeNull();
  }
});

test("Bot and chat names with markup stay text", async () => {
  const evil = '<img src=x onerror="alert(1)">';
  const row = worktree({
    branch: "viki/evil",
    bot_copy: botCopy({ bot_name: evil, title: "<b>x</b>" }),
  });
  await setup(stub([row]));
  expect(screen.getByText(`Bot worktree: ${evil} · <b>x</b>`)).toBeTruthy();
  expect(document.querySelector("img, b")).toBeNull();
});

test("Removing a Bot copy adds the consequence to the confirm; another row's does not", async () => {
  const rows = [
    worktree({ branch: "viki/bot", bot_copy: botCopy() }),
    worktree({ branch: "viki/plain" }),
  ];
  const api = stub(rows);
  await setup(api);
  const warning = EN["worktrees.bot.remove_warning"];
  fireEvent.click(rowOf("viki/bot").getByRole("button", { name: "Remove worktree…" }));
  const dialog = screen.getByRole("alertdialog");
  expect(text(dialog)).toContain(warning);
  expect(text(dialog)).toContain("The branch viki/bot and its commits stay.");
  fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
  fireEvent.click(rowOf("viki/plain").getByRole("button", { name: "Remove worktree…" }));
  expect(text(screen.getByRole("alertdialog"))).not.toContain(warning);
  expect(api.remove).not.toHaveBeenCalled();
});

const SAVED = "ab".repeat(32);
const CURRENT = "cd".repeat(32);
const CHANGED_WORDS = EN["worktrees.refusal.git_settings_changed"];
const changedError = () => new RootsApiError("git_settings_changed");

function settingsStub(over: Partial<RootsApi> = {}, held: WorktreeJson[] = []) {
  return stub(held, {
    remove: vi.fn().mockRejectedValue(changedError()),
    gitSettings: vi.fn().mockResolvedValue(SAVED),
    confirmGitSettings: vi.fn().mockResolvedValue(CURRENT),
    ...over,
  });
}
const confirmButton = () => screen.getByRole("button", { name: "Confirm the current settings" });
const openDialog = async () => {
  fireEvent.click(confirmButton());
  await settle();
};
const live = () => worktree({ branch: "viki/live" });
const refuseViaRemove = async () => removeFirst();

test("a refused Remove shows the project's settings sentence once, with the way out", async () => {
  const api = settingsStub({}, [live()]);
  await setup(api);
  await refuseViaRemove();
  expect(screen.getAllByText(CHANGED_WORDS)).toHaveLength(1);
  expect(screen.getByRole("alert").textContent).toBe(CHANGED_WORDS);
  expect(confirmButton()).toBeTruthy();
  // Nothing is read or sent until the button is clicked.
  expect(api.gitSettings).not.toHaveBeenCalled();
  expect(api.confirmGitSettings).not.toHaveBeenCalled();
});

test("without the two client methods the sentence shows and no confirm is offered", async () => {
  const refused = { remove: vi.fn().mockRejectedValue(changedError()) };
  await setup(stub([live()], refused));
  await refuseViaRemove();
  expect(screen.getByRole("alert").textContent).toBe(CHANGED_WORDS);
  expect(screen.queryByRole("button", { name: "Confirm the current settings" })).toBeNull();
  cleanup();
  await setup(stub([live()], { ...refused, gitSettings: vi.fn().mockResolvedValue(SAVED) }));
  await refuseViaRemove();
  expect(screen.queryByRole("button", { name: "Confirm the current settings" })).toBeNull();
});

test("a settings refusal on the opening archives read shows the way out without a click", async () => {
  await setup(settingsStub({ archives: vi.fn().mockRejectedValue(changedError()) }));
  expect(screen.getByRole("alert").textContent).toBe(CHANGED_WORDS);
  expect(confirmButton()).toBeTruthy();
});

test("another refusal on the opening archives read offers no confirm", async () => {
  await setup(
    settingsStub({ archives: vi.fn().mockRejectedValue(new RootsApiError("unavailable")) }),
  );
  expect(screen.queryByRole("button", { name: "Confirm the current settings" })).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

const gone = () => worktree({ branch: "viki/gone", state: "removed" });
test.each([
  [
    "Remove",
    async () => {
      await setup(settingsStub({}, [live()]));
      await refuseViaRemove();
    },
  ],
  [
    "Start chat",
    async () => {
      await setup(settingsStub({}, [live()]), { start: async () => "git_settings_changed" });
      fireEvent.click(screen.getByRole("button", { name: "Start chat" }));
      await settle();
    },
  ],
  [
    "Restore",
    async () => {
      const row = gone();
      const api = settingsStub(
        {
          restore: vi.fn().mockRejectedValue(changedError()),
          archives: vi.fn().mockResolvedValue({
            enabled: true,
            archives: [
              { worktree_id: row.worktree_id, oid: OID, archived_at: "2026-10-20T00:00:00Z" },
            ],
          }),
        },
        [row],
      );
      await setup(api);
      fireEvent.click(screen.getByRole("button", { name: /^Restore worktree archived / }));
      await settle();
    },
  ],
  [
    "Clean up",
    async () => {
      const row = live();
      await setup(settingsStub({ done: vi.fn().mockRejectedValue(changedError()) }, [row]), {
        extra: { decisions: planOf(decision(row)) },
      });
      await cleanUpRow();
    },
  ],
])("a %s refused for changed settings shows the sentence once, with the button", async (_, run) => {
  await run();
  expect(screen.getAllByText(CHANGED_WORDS)).toHaveLength(1);
  expect(screen.getAllByRole("alert")).toHaveLength(1);
  expect(confirmButton()).toBeTruthy();
});

test("the next action clears the settings sentence until it is refused again", async () => {
  const row = live();
  const remove = vi
    .fn()
    .mockRejectedValueOnce(changedError())
    .mockResolvedValueOnce({ worktree: row, outcome: "kept", reason: "dirty", changes: 1 });
  await setup(settingsStub({ remove }, [row]));
  await refuseViaRemove();
  expect(screen.queryAllByText(CHANGED_WORDS)).toHaveLength(1);
  await refuseViaRemove();
  expect(screen.queryByText(CHANGED_WORDS)).toBeNull();
  expect(screen.queryByRole("button", { name: "Confirm the current settings" })).toBeNull();
});

test("the button reads the saved hash, then asks in a dialog with Cancel focused", async () => {
  const api = settingsStub({}, [live()]);
  await setup(api);
  await refuseViaRemove();
  await openDialog();
  expect(api.gitSettings).toHaveBeenCalledWith(W, expect.any(AbortSignal));
  expect(api.confirmGitSettings).not.toHaveBeenCalled();
  const dialog = screen.getByRole("alertdialog");
  expect(dialog.getAttribute("aria-label")).toBe("Confirm the current settings");
  expect(text(dialog)).toContain(EN["worktrees.git_settings.confirm_body"]);
  // Nothing says this cannot be undone.
  expect(dialog.querySelector(".confirm-dialog-irreversible")).toBeNull();
  expect(document.activeElement).toBe(dialogButton("Cancel"));
});

test("Cancel sends nothing, closes the dialog and keeps the way out", async () => {
  const api = settingsStub({}, [live()]);
  await setup(api);
  await refuseViaRemove();
  await openDialog();
  fireEvent.click(dialogButton("Cancel"));
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(api.confirmGitSettings).not.toHaveBeenCalled();
  expect(screen.getByText(CHANGED_WORDS)).toBeTruthy();
  expect(confirmButton()).toBeTruthy();
});

test("Confirm sends the reviewed hash with both identity fields, then refreshes", async () => {
  const api = settingsStub({}, [live()]);
  await setup(api);
  await refuseViaRemove();
  const roots = vi.mocked(api.worktrees).mock.calls.length;
  const archives = vi.mocked(api.archives).mock.calls.length;
  await openDialog();
  fireEvent.click(dialogButton("Confirm the current settings"));
  await settle();
  expect(api.confirmGitSettings).toHaveBeenCalledTimes(1);
  expect(api.confirmGitSettings).toHaveBeenCalledWith(
    W,
    { policy_revision: 3, root_physical_id: "1:2", expected_fingerprint: SAVED },
    expect.any(AbortSignal),
  );
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(screen.queryByText(CHANGED_WORDS)).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("The current settings are confirmed.");
  expect(vi.mocked(api.worktrees).mock.calls.length).toBeGreaterThan(roots);
  expect(vi.mocked(api.archives).mock.calls.length).toBeGreaterThan(archives);
});

test("while it confirms, the dialog is busy, Cancel does nothing and a second click sends nothing", async () => {
  const waiting = deferred<string>();
  const api = settingsStub({ confirmGitSettings: vi.fn().mockReturnValue(waiting.promise) }, [
    live(),
  ]);
  await setup(api);
  await refuseViaRemove();
  await openDialog();
  fireEvent.click(dialogButton("Confirm the current settings"));
  await settle();
  const busy = dialogButton("Confirming…");
  expect(busy.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(busy);
  fireEvent.click(dialogButton("Cancel"));
  await settle();
  expect(api.confirmGitSettings).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("alertdialog")).toBeTruthy();
  // The way out behind the dialog is disabled too.
  expect(
    (screen.getByRole("button", { name: "Confirm the current settings" }) as HTMLButtonElement)
      .disabled,
  ).toBe(true);
  await act(async () => waiting.resolve(CURRENT));
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(api.confirmGitSettings).toHaveBeenCalledTimes(1);
});

test("a stale confirm (409) closes the dialog, says it plainly and is not retried", async () => {
  const api = settingsStub(
    { confirmGitSettings: vi.fn().mockRejectedValue(new RootsApiError("baseline_changed")) },
    [live()],
  );
  await setup(api);
  await refuseViaRemove();
  await openDialog();
  fireEvent.click(dialogButton("Confirm the current settings"));
  await settle();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(api.confirmGitSettings).toHaveBeenCalledTimes(1);
  // The project is still refused; the failure is a second alert and the button is usable again.
  expect(screen.getAllByRole("alert").map(text)).toEqual([
    CHANGED_WORDS,
    "That did not work. Try again.",
  ]);
  expect((confirmButton() as HTMLButtonElement).disabled).toBe(false);
  // A new try reads the hash again rather than reusing the stale one.
  vi.mocked(api.gitSettings as NonNullable<RootsApi["gitSettings"]>).mockResolvedValue(CURRENT);
  await openDialog();
  expect(api.gitSettings).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("That did not work. Try again.")).toBeNull();
  expect(screen.getByRole("alertdialog")).toBeTruthy();
});

test.each(["git_settings_unavailable", "trust_required", "workspace_changed", "unavailable"])(
  "a confirm failing with %s shows its words beside the way out and changes nothing else",
  async (code) => {
    const api = settingsStub(
      { confirmGitSettings: vi.fn().mockRejectedValue(new RootsApiError(code)) },
      [live()],
    );
    await setup(api);
    await refuseViaRemove();
    await openDialog();
    fireEvent.click(dialogButton("Confirm the current settings"));
    await settle();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(screen.getAllByRole("alert")).toHaveLength(2);
    expect(screen.getByText(CHANGED_WORDS)).toBeTruthy();
    expect(screen.queryByText("The current settings are confirmed.")).toBeNull();
  },
);

test("a confirm whose answer was lost says it may have finished", async () => {
  const api = settingsStub(
    { confirmGitSettings: vi.fn().mockRejectedValue(new TypeError("Failed to fetch")) },
    [live()],
  );
  await setup(api);
  await refuseViaRemove();
  await openDialog();
  fireEvent.click(dialogButton("Confirm the current settings"));
  await settle();
  expect(screen.getAllByRole("alert").map(text)).toEqual([
    CHANGED_WORDS,
    EN["projects.table.no_answer"],
  ]);
});

test("no saved baseline or a failed read opens no dialog and says so", async () => {
  const api = settingsStub({ gitSettings: vi.fn().mockResolvedValue(null) }, [live()]);
  await setup(api);
  await refuseViaRemove();
  await openDialog();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(api.confirmGitSettings).not.toHaveBeenCalled();
  expect(screen.getAllByRole("alert")).toHaveLength(2);
  cleanup();
  const failing = settingsStub({ gitSettings: vi.fn().mockRejectedValue(new Error("network")) }, [
    live(),
  ]);
  await setup(failing);
  await refuseViaRemove();
  await openDialog();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(failing.confirmGitSettings).not.toHaveBeenCalled();
  expect(screen.getByText("That did not work. Try again.")).toBeTruthy();
});

test("a read in flight cannot be repeated, and its button says Confirming…", async () => {
  const read = deferred<string | null>();
  const api = settingsStub({ gitSettings: vi.fn().mockReturnValue(read.promise) }, [live()]);
  await setup(api);
  await refuseViaRemove();
  fireEvent.click(confirmButton());
  await settle();
  const busy = screen.getByRole("button", { name: "Confirming…" }) as HTMLButtonElement;
  expect(busy.disabled).toBe(true);
  fireEvent.click(busy);
  expect(api.gitSettings).toHaveBeenCalledTimes(1);
  await act(async () => read.resolve(SAVED));
  expect(screen.getByRole("alertdialog")).toBeTruthy();
});

test.each(["folder", "api"])(
  "an answer that lands after the %s changed updates nothing on screen",
  async (what) => {
    const waiting = deferred<string>();
    const row = live();
    const api = settingsStub({ confirmGitSettings: vi.fn().mockReturnValue(waiting.promise) }, [
      row,
    ]);
    const handlers = handlersOf({});
    const view = render(<Harness api={api} folder={folder()} handlers={handlers} extra={{}} />);
    await act(async () => {
      await refreshRoots(api);
    });
    await settle();
    await refuseViaRemove();
    await openDialog();
    fireEvent.click(dialogButton("Confirm the current settings"));
    await settle();
    expect(api.confirmGitSettings).toHaveBeenCalledWith(W, expect.anything(), expect.anything());
    const other = { ...folder(), workspace_id: OTHER } as WorkspaceJson;
    const otherApi = stub();
    const next = what === "folder" ? { api, folder: other } : { api: otherApi, folder: folder() };
    view.rerender(<Harness {...next} handlers={handlers} extra={{}} />);
    await settle();
    const watched = what === "folder" ? api : otherApi;
    const reads = vi.mocked(watched.worktrees).mock.calls.length;
    await act(async () => waiting.resolve(CURRENT));
    expect(screen.queryByText("The current settings are confirmed.")).toBeNull();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(vi.mocked(watched.worktrees).mock.calls.length).toBe(reads);
    expect(api.confirmGitSettings).toHaveBeenCalledTimes(1);
  },
);

test("leaving the tab aborts the read and the confirm", async () => {
  const signals: (AbortSignal | undefined)[] = [];
  const waiting = deferred<string>();
  const api = settingsStub(
    {
      gitSettings: vi.fn().mockImplementation(async (_w: string, signal?: AbortSignal) => {
        signals.push(signal);
        return SAVED;
      }),
      confirmGitSettings: vi
        .fn()
        .mockImplementation((_w: string, _b: unknown, signal?: AbortSignal) => {
          signals.push(signal);
          return waiting.promise;
        }),
    },
    [live()],
  );
  await setup(api);
  await refuseViaRemove();
  await openDialog();
  fireEvent.click(dialogButton("Confirm the current settings"));
  await settle();
  expect(signals).toHaveLength(2);
  expect(signals.every((signal) => signal && !signal.aborted)).toBe(true);
  cleanup();
  expect(signals.every((signal) => signal?.aborted)).toBe(true);
  await act(async () => waiting.reject(new Error("aborted")));
});

const moveStub = (over: Partial<OutsideApi> = {}): OutsideApi => ({
  list: vi.fn().mockResolvedValue({ rows: [], claudeCount: 0, base: ["main"] }),
  remove: vi.fn(),
  adopt: vi.fn(),
  move: vi.fn().mockResolvedValue({}),
  ...over,
});
const moveIn = () => screen.getByRole("button", { name: "Move in" });
const nameBox = () => screen.getByLabelText("Name for the worktree") as HTMLInputElement;
const submitMove = async (name: string) => {
  fireEvent.click(moveIn());
  fireEvent.change(nameBox(), { target: { value: name } });
  fireEvent.click(screen.getByRole("button", { name: "Move" }));
  await settle();
};

test("an adopted ready row says Adopted, offers Move in and no cleanup wording", async () => {
  const adopted = worktree({ branch: "feat/adopted", origin: "adopted" });
  const plain = worktree({ branch: "feat/plain" });
  await setup(stub([adopted, plain]), { outsideApi: moveStub() });
  expect(rowOf("feat/adopted").getByText("Adopted")).toBeTruthy();
  expect(rowOf("feat/adopted").getByRole("button", { name: "Move in" })).toBeTruthy();
  expect(
    rowOf("feat/adopted").getByText("VIKI Agent never cleans up an adopted worktree by itself."),
  ).toBeTruthy();
  expect(rowOf("feat/plain").queryByRole("button", { name: "Move in" })).toBeNull();
  expect(rowOf("feat/plain").queryByText("Adopted")).toBeNull();
  expect(rowOf("feat/plain").queryByText(/never cleans up/)).toBeNull();
});

test("a kept adopted row and a row without the outside client offer no Move in", async () => {
  await setup(stub([worktree({ branch: "feat/k", origin: "adopted", state: "kept" })]), {
    outsideApi: moveStub(),
  });
  expect(screen.queryByRole("button", { name: "Move in" })).toBeNull();
  cleanup();
  await setup(stub([worktree({ branch: "feat/k2", origin: "adopted" })]));
  expect(screen.queryByRole("button", { name: "Move in" })).toBeNull();
});

test("Move in refuses a bad name without a request", async () => {
  const outsideApi = moveStub();
  await setup(stub([worktree({ branch: "feat/a", origin: "adopted" })]), { outsideApi });
  for (const bad of [
    "",
    "Upper",
    "has space",
    "a".repeat(65),
    "a/b",
    ".x",
    "-x",
    "x.",
    "a..b",
    "con",
  ]) {
    await submitMove(bad);
    expect(screen.getByRole("alert").textContent).toBe(
      "A name starts with a lowercase letter or number and uses lowercase letters, numbers and . _ - (up to 64 characters). It cannot end in a dot or .lock, contain .., or be a Windows name such as con.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  }
  expect(outsideApi.move).not.toHaveBeenCalled();
});

test("Move in sends the row's admission values, shows Moving… and reloads the list", async () => {
  let release: (value: unknown) => void = () => {};
  const move = vi.fn().mockImplementation(() => new Promise((resolve) => (release = resolve)));
  const row = worktree({ branch: "feat/a", origin: "adopted" });
  const api = stub([row]);
  await setup(api, { outsideApi: moveStub({ move }) });
  const before = vi.mocked(api.worktrees).mock.calls.length;
  await submitMove("my-tree_1.x");
  expect(move).toHaveBeenCalledWith(
    row.worktree_id,
    { policy_revision: 3, root_physical_id: "1:2", name: "my-tree_1.x" },
    expect.anything(),
  );
  expect(screen.getByText("Moving…")).toBeTruthy();
  await act(async () => release({}));
  expect(vi.mocked(api.worktrees).mock.calls.length).toBeGreaterThan(before);
  expect(screen.queryByText("Moving…")).toBeNull();
  expect(screen.queryByLabelText("Name for the worktree")).toBeNull();
});

test.each([
  ["name_taken", "Another worktree already has that name."],
  [
    "has_chats",
    "A chat's history is tied to this folder, so moving it would cut the chat off from it.",
  ],
  ["other_volume", "It is on another drive, so it can't be moved."],
  ["locked", "Git has it locked. Unlock it first."],
  ["worktree_in_use", "A chat, check or preview is using it."],
  ["in_progress", EN["projects.refusal.in_progress"]],
  ["embedded_repo", EN["projects.refusal.embedded_repo"]],
  ["not_adopted", EN["projects.refusal.not_adopted"]],
  ["surprise", "That did not work. Try again."],
])("Move in words the refusal %s plainly", async (code, words) => {
  const move = vi.fn().mockRejectedValue(new RootsApiError(code));
  await setup(stub([worktree({ branch: "feat/a", origin: "adopted" })]), {
    outsideApi: moveStub({ move }),
  });
  await submitMove("fine");
  expect(screen.getByRole("alert").textContent).toBe(words);
});

test("a Move in whose answer was lost says it may have finished", async () => {
  const move = vi.fn().mockRejectedValue(new TypeError("Failed to fetch"));
  await setup(stub([worktree({ branch: "feat/a", origin: "adopted" })]), {
    outsideApi: moveStub({ move }),
  });
  await submitMove("fine");
  expect(screen.getByRole("alert").textContent).toBe(EN["projects.table.no_answer"]);
});

test("the outside list is mounted only with its client", async () => {
  const outsideApi = moveStub();
  await setup(stub(), { outsideApi });
  expect(outsideApi.list).toHaveBeenCalled();
  expect(screen.getByText(EN["worktrees.outside.empty"])).toBeTruthy();
  cleanup();
  await setup(stub());
  expect(screen.queryByText(EN["worktrees.outside.empty"])).toBeNull();
});

test("a card copy's Open card opens the card its row names; without the handler it is no button", async () => {
  const card = { vault_id: "00000000-0000-4000-8000-0000000000c1", ref: "kanban/fix-login.md" };
  const patch = (group: ProjectGroup): ProjectGroup => ({
    ...group,
    rows: group.rows.map((r) => ({ ...r, card, action: { kind: "open_card" as const } })),
  });
  const row = worktree({ branch: "viki/card" });
  const onOpenCard = vi.fn();
  const { onOpenWorktree } = await setup(stub([row]), { onOpenCard, extra: { patch } });
  fireEvent.click(rowOf("viki/card").getByRole("button", { name: "Open card" }));
  expect(onOpenCard).toHaveBeenCalledWith(card);
  expect(onOpenWorktree).not.toHaveBeenCalled();
  cleanup();
  resetRoots();
  await setup(stub([row]), { extra: { patch } });
  expect(rowOf("viki/card").queryByRole("button", { name: "Open card" })).toBeNull();
});

test.each([
  [{ changes: 500, committable: false, truncated: true, operation: null }, "500+ changed"],
  [{ changes: 3, committable: true, operation: null }, "3 changed"],
  [{ changes: 3, committable: false, operation: "merge" }, "3 changed"],
])("git words for %j read %s", (git, words) => {
  const row = { facts: { git: { ahead: 0, behind: 0, ...git } }, gitUnknown: false };
  expect(gitWords(row as never)).toBe(words);
});

test("outcomeWords says why a worktree was kept, with no doubled prefix", () => {
  const wt = { branch: "viki/fix" };
  const kept = (reason: string | null, changes: number | null = null) =>
    ({ outcome: "kept", reason, changes }) as never;
  expect(outcomeWords(wt, { outcome: "removed", reason: null, changes: null } as never)).toBe(
    "Removed the worktree, and its scratch folder, if it had one, unless a program still had it open. The branch viki/fix stays.",
  );
  expect(outcomeWords(wt, kept("dirty", 3))).toBe(
    "Not removed: 3 changed or new files. Commit or discard them first.",
  );
  expect(outcomeWords(wt, kept("in_progress"))).toBe(
    "Kept the worktree. A merge, rebase, cherry-pick or revert is in progress.",
  );
  expect(outcomeWords(wt, kept("protected_inside"))).toBe(
    "Kept the worktree: a protected folder, such as a vault, is inside it. Move that folder out of the worktree, then try again.",
  );
  expect(outcomeWords(wt, kept("unknown_state"))).toBe(
    "Git did not remove the worktree. Check its folder, then try again.",
  );
});

test("a worktree cleaned up from the tree beside the page reads the archives again", async () => {
  const api = stub([worktree({ branch: "viki/x" }), worktree({ branch: "viki/y" })]);
  await setup(api);
  const reads = vi.mocked(api.archives).mock.calls.length;
  vi.mocked(api.worktrees).mockImplementation(stub([]).worktrees);
  await act(async () => {
    await refreshRoots(api);
  });
  await settle();
  expect(api.archives).toHaveBeenCalledTimes(reads + 1);
});

test("a worktree still being removed keeps its archive read for when it is gone", async () => {
  const x = worktree({ branch: "viki/x" });
  const api = stub([x]);
  await setup(api);
  const read = async (held: WorktreeJson[]) => {
    vi.mocked(api.worktrees).mockImplementation(stub(held).worktrees);
    await act(async () => {
      await refreshRoots(api);
    });
    await settle();
  };
  await read([{ ...x, state: "removing" }]);
  expect(screen.queryByText("viki/x")).toBeNull();
  vi.mocked(api.archives).mockResolvedValue({
    enabled: true,
    archives: [archive({ worktree_id: x.worktree_id })],
  });
  await read([]);
  expect(within(screen.getByRole("region", SECTION)).getAllByRole("button")).toHaveLength(1);
});

test("each row says its merge state, a recent one too, and nothing before it is judged", async () => {
  const rows = ["pr", "plain", "open", "unread", "unjudged"].map((name, index) =>
    worktree({
      worktree_id: `00000000-0000-4000-8000-00000000f00${index}`,
      name,
      branch: `viki/${name}`,
    }),
  );
  const [pr, plain, open, unread] = rows as [
    WorktreeJson,
    WorktreeJson,
    WorktreeJson,
    WorktreeJson,
  ];
  await setup(stub(rows, { done: vi.fn() }), {
    extra: {
      decisions: planOf(
        decision(pr, { action: "keep", reason: "live", merged: true, merged_pr: 12 }),
        decision(plain, { merged: true, merged_pr: null }),
        decision(open, { action: "keep", reason: "recent", merged: false, merged_pr: null }),
        decision(unread, { action: "keep", reason: "recent", merged: null, merged_pr: null }),
      ),
    },
  });
  const chips = (name: string) =>
    [...(screen.getByText(name).closest("tbody")?.querySelectorAll(".chip") ?? [])].map(text);
  expect(chips("pr")).toEqual(["Merged #12"]);
  expect(chips("plain")).toEqual(["Merged"]);
  expect(chips("open")).toEqual(["Not merged"]);
  expect(chips("unread")).toEqual(["Not checked"]);
  expect(chips("unjudged")).toEqual([]);

  fireEvent.click(rowOf("pr").getByRole("button", { name: "Remove worktree…" }));
  expect(text(screen.getByRole("alertdialog"))).toContain(
    "Its work is merged (PR #12). This deletes the worktree's folder",
  );
  fireEvent.click(dialogButton("Cancel"));
  fireEvent.click(rowOf("open").getByRole("button", { name: "Remove worktree…" }));
  expect(text(screen.getByRole("alertdialog"))).toContain("Its work is not merged.");
  fireEvent.click(dialogButton("Cancel"));
  fireEvent.click(rowOf("plain").getByRole("button", { name: "Clean up" }));
  expect(text(screen.getByRole("alertdialog"))).toContain("Its work is merged. This deletes");
});
