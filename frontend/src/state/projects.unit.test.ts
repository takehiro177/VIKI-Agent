import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../clients/app/shellApi";
import {
  type PullJson,
  type PullProjectJson,
  type PullProjectRowJson,
  type PullsApi,
  PullsApiError,
} from "../clients/code/pullsApi";
import {
  type DecisionJson,
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../clients/code/rootsApi";
import { StorageApiError, type StorageJson } from "../clients/code/storageApi";
import {
  type FetchJson,
  type HealthJson,
  type HealthWorktreeJson,
  type SyncApi,
  SyncApiError,
} from "../clients/code/syncApi";
import { en } from "../i18n";
import type { PrimaryAction } from "./primaryAction";
import {
  actionLabel,
  type ChatActivity,
  createProjectsStore,
  createRefusalText,
  type DecisionRead,
  type HealthRead,
  keptReasonText,
  nextLine,
  type PendingCreation,
  type ProjectGroup,
  type PullRead,
  projectRows,
  projectsSummary,
  stageLabel,
  summaryLine,
} from "./projects";
import { resetRoots, useRoots } from "./sessionRoots";
import { STAGE_ORDER } from "./stage";

const P1 = "00000000-0000-4000-8000-0000000000a1";
const P2 = "00000000-0000-4000-8000-0000000000a2";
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
function tree(over: Partial<WorktreeJson> & { branch: string }): WorktreeJson {
  seq += 1;
  const id = `10000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
  return {
    worktree_id: id,
    workspace_id: P1,
    base_oid: "a".repeat(40),
    path: `C:/home/me/work/app/${over.branch}`,
    state: "ready",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-01T00:00:00.000Z",
    origin: "ui",
    ...over,
  };
}

function root(session: string, workspace: string, worktree: string | null, extra = {}) {
  return {
    session_id: session,
    workspace_id: workspace,
    worktree_id: worktree,
    ...extra,
  } as SessionRootJson;
}

function rootsOf(roots: SessionRootJson[], worktrees: WorktreeJson[]) {
  return {
    roots: new Map(roots.map((r) => [r.session_id, r])),
    worktrees,
    loaded: true,
    rootsComplete: true,
  };
}

function decision(
  worktree: WorktreeJson,
  reason: DecisionJson["reason"],
  action: DecisionJson["action"] = "keep",
): DecisionJson {
  return {
    worktree_id: worktree.worktree_id,
    action,
    reason,
    idle_since: null,
    eligible_at: null,
    bytes: null,
  };
}

const ok = (...rows: DecisionJson[]): DecisionRead => ({
  status: "ok",
  byWorktree: new Map(rows.map((row) => [row.worktree_id, row])),
});

function rowsFor(
  input: Partial<Parameters<typeof projectRows>[0]> & { worktrees?: WorktreeJson[] },
): ProjectGroup[] {
  const worktrees = input.worktrees ?? [];
  return projectRows({
    folders: input.folders ?? [folder({ workspace_id: P1, name: "app" })],
    roots: input.roots ?? rootsOf([], worktrees),
    activity: input.activity ?? new Map<string, ChatActivity>(),
    pending: input.pending ?? [],
    decisions: input.decisions ?? new Map(),
    ...(input.health ? { health: input.health } : {}),
    ...(input.pulls ? { pulls: input.pulls } : {}),
    ...(input.activeWorkspaceId !== undefined
      ? { activeWorkspaceId: input.activeWorkspaceId }
      : {}),
  });
}

const HEAD = "c".repeat(40);

function pullJson(over: Partial<PullJson> = {}): PullJson {
  return {
    number: 41,
    title: "Fix login",
    url: "https://github.com/o/r/pull/41",
    state: "OPEN",
    is_draft: false,
    review_decision: "APPROVED",
    head_ref_name: "viki/pr",
    head_ref_oid: HEAD,
    updated_at: null,
    checks: [],
    mergeable: "MERGEABLE",
    merge_state: "CLEAN",
    base_ref_name: "main",
    ...over,
  };
}

/** One row of a `/pulls` answer: the worktree's pull request, which matches its head by default. */
function pullRow(
  wt: WorktreeJson,
  over: Partial<PullJson> | null = {},
  headMatches = true,
): PullProjectRowJson {
  return {
    worktree_id: wt.worktree_id,
    pull: over === null ? null : pullJson(over),
    others: [],
    head_matches: headMatches,
  };
}

function pullsOf(
  rows: PullProjectRowJson[],
  over: Partial<PullRead> = {},
): ReadonlyMap<string, PullRead> {
  return new Map([
    [
      P1,
      {
        status: "ok",
        refusal: null,
        byWorktree: new Map(rows.map((row) => [row.worktree_id, row])),
        ...over,
      },
    ],
  ]);
}

const OID_B = "b".repeat(40);
const ORIGIN = { name: "origin/main", oid: OID_B, remote: "origin" } as const;
const NO_REMOTE = { name: null, state: "none", ahead: null, behind: null } as const;

function healthRow(wt: WorktreeJson, over: Partial<HealthWorktreeJson> = {}): HealthWorktreeJson {
  return {
    worktree_id: wt.worktree_id,
    branch: wt.branch,
    head_oid: OID_B,
    changes: 0,
    truncated: false,
    conflicts: 0,
    operation: null,
    base_ahead: 0,
    base_behind: 0,
    remote: NO_REMOTE,
    ...over,
  };
}

function healthOf(
  rows: HealthJson["worktrees"],
  over: Partial<HealthRead> = {},
): ReadonlyMap<string, HealthRead> {
  return new Map([
    [
      P1,
      {
        status: "ok",
        base: { name: "main", oid: OID_B, remote: null },
        main: { branch: "main", changes: 0, truncated: false },
        byWorktree: new Map(rows.map((row) => [row.worktree_id, row])),
        ...over,
      },
    ],
  ]);
}

describe("projectRows", () => {
  test("only code folders become projects; a vault is left out", () => {
    const groups = rowsFor({
      folders: [
        folder({ workspace_id: P1, name: "app" }),
        folder({ workspace_id: VAULT, name: "notes", kind: "vault" }),
      ],
    });
    expect(groups.map((g) => g.name)).toEqual(["app"]);
  });

  test("a project with no worktrees has an empty row list", () => {
    const [group] = rowsFor({});
    expect(group?.rows).toEqual([]);
  });

  test("a rootless chat counts on the cli tree it made, as workTreeOf ties it", () => {
    const S = "s-vault";
    const mine = tree({
      branch: "viki/mine",
      name: "mine",
      origin: "cli",
      owner_session: S,
      created_at: "2026-12-02T00:00:00.000Z",
    });
    const older = tree({
      branch: "viki/older",
      name: "older",
      origin: "cli",
      owner_session: S,
      created_at: "2026-12-01T00:00:00.000Z",
    });
    const ofMain = tree({
      branch: "viki/of-main",
      name: "of-main",
      origin: "cli",
      owner_session: "s-main",
    });
    const byUi = tree({ branch: "viki/by-ui", name: "by-ui", origin: "ui", owner_session: S });
    const worktrees = [mine, older, ofMain, byUi];
    const roots = rootsOf([root("s-main", P1, null)], worktrees);
    const countsOf = (over: Parameters<typeof rowsFor>[0] = {}) =>
      Object.fromEntries(
        (rowsFor({ roots, worktrees, ...over })[0]?.rows ?? []).map((r) => [
          r.name,
          r.facts.chats.count,
        ]),
      );
    // the newest live cli tree of S counts S; the older one, the main chat's tree and a ui tree do not
    expect(countsOf()).toEqual({ mine: 1, older: 0, "of-main": 0, "by-ui": 0 });
    // S working: the tree reads Working with S as its running chat
    const [group] = rowsFor({
      roots,
      worktrees,
      activity: new Map<string, ChatActivity>([[S, "working"]]),
    });
    const row = group?.rows.find((r) => r.name === "mine");
    expect(row?.stage).toBe("working");
    expect(row?.facts.chats.runningId).toBe(S);
    // S needs you: needs_you with S as its waiting chat
    const [asking] = rowsFor({
      roots,
      worktrees,
      activity: new Map<string, ChatActivity>([[S, "needs"]]),
    });
    expect(asking?.rows.find((r) => r.name === "mine")?.facts.chats.waitingId).toBe(S);
    // with a code folder active, S has a folder of its own and counts on no tree
    expect(countsOf({ activeWorkspaceId: P1 })).toEqual({
      mine: 0,
      older: 0,
      "of-main": 0,
      "by-ui": 0,
    });
  });

  test("trust follows the ordinary policy and a folder that is gone is flagged", () => {
    const groups = rowsFor({
      folders: [
        folder({ workspace_id: P1, name: "a" }),
        folder({ workspace_id: P2, name: "b", policy: "protected", root_available: false }),
      ],
    });
    expect(groups.map((g) => [g.trusted, g.gone])).toEqual([
      [true, false],
      [false, true],
    ]);
  });

  test("rows sort by STAGE_ORDER: needs_you, merged, ready_to_merge, working, in_review, setting_up, idle, missing", () => {
    const idle = tree({ branch: "viki/idle", name: "idle" });
    const waiting = tree({ branch: "viki/fix", name: "fix" });
    const working = tree({ branch: "viki/bot", name: "bot" });
    const merged = tree({ branch: "viki/dark", name: "dark" });
    const ready = tree({ branch: "viki/ready", name: "ready" });
    const review = tree({ branch: "viki/review", name: "review" });
    const creating = tree({ branch: "viki/new", name: "new", state: "creating" });
    const gone = tree({ branch: "viki/gone", name: "gone" });
    const roots = rootsOf(
      [
        root("s-wait", P1, waiting.worktree_id),
        root("s-run", P1, working.worktree_id),
        root("s-idle", P1, idle.worktree_id),
      ],
      [idle, waiting, working, merged, ready, review, creating, gone],
    );
    const [group] = rowsFor({
      roots,
      activity: new Map<string, ChatActivity>([
        ["s-wait", "needs"],
        ["s-run", "working"],
        ["s-idle", "idle"],
      ]),
      decisions: new Map([
        [P1, ok(decision(merged, "merged", "remove"), decision(gone, "missing"))],
      ]),
      pulls: pullsOf([
        pullRow(ready, { checks: [] }),
        pullRow(review, { review_decision: "REVIEW_REQUIRED" }),
      ]),
    });
    expect(group?.rows.map((r) => [r.name, r.stage])).toEqual([
      ["fix", "needs_you"],
      ["dark", "merged"],
      ["ready", "ready_to_merge"],
      ["bot", "working"],
      ["review", "in_review"],
      ["new", "setting_up"],
      ["idle", "idle"],
      ["gone", "missing"],
    ]);
    expect(STAGE_ORDER).toEqual([
      "needs_you",
      "merged",
      "ready_to_merge",
      "working",
      "in_review",
      "setting_up",
      "idle",
      "missing",
    ]);
  });

  test("equal stages keep a stable order by name; a row without a name shows its branch", () => {
    const [group] = rowsFor({
      worktrees: [
        tree({ branch: "viki/zed", name: "zed" }),
        tree({ branch: "nest/alpha" }),
        tree({ branch: "viki/mid", name: "mid" }),
      ],
    });
    expect(group?.rows.map((r) => r.name)).toEqual(["mid", "nest/alpha", "zed"]);
  });

  test("removed and removing worktrees are not rows; kept ones are", () => {
    const [group] = rowsFor({
      worktrees: [
        tree({ branch: "a", name: "a", state: "removed" }),
        tree({ branch: "b", name: "b", state: "removing" }),
        tree({ branch: "c", name: "c", state: "kept" }),
      ],
    });
    expect(group?.rows.map((r) => r.name)).toEqual(["c"]);
  });

  test("a worktree belongs to its own project only", () => {
    const groups = rowsFor({
      folders: [folder({ workspace_id: P1, name: "a" }), folder({ workspace_id: P2, name: "b" })],
      worktrees: [
        tree({ branch: "x", name: "x" }),
        tree({ branch: "y", name: "y", workspace_id: P2 }),
        tree({ branch: "z", name: "z", workspace_id: VAULT }),
      ],
    });
    expect(groups.map((g) => g.rows.map((r) => r.name))).toEqual([["x"], ["y"]]);
  });

  test("a row carries the fields the page needs", () => {
    const wt = tree({
      branch: "viki/fix",
      name: "fix",
      purpose: "Fix login",
      pinned: true,
      card: { vault_id: "v", ref: "kanban/x.md" },
      origin: "cli",
      bot_copy: { kind: "task", bot_name: "Chief", title: null, released: false },
    });
    const [group] = rowsFor({ worktrees: [wt] });
    expect(group?.rows[0]).toMatchObject({
      kind: "worktree",
      key: wt.worktree_id,
      worktreeId: wt.worktree_id,
      pendingId: null,
      workspaceId: P1,
      branch: "viki/fix",
      purpose: "Fix login",
      pinned: true,
      card: { vault_id: "v", ref: "kanban/x.md" },
      origin: "cli",
      bot: true,
      error: null,
    });
  });

  test("chats attach by worktree, including a task's extra worktree, and main checkout chats by folder", () => {
    const a = tree({ branch: "a", name: "a" });
    const b = tree({ branch: "b", name: "b" });
    const roots = rootsOf(
      [
        root("s1", P1, a.worktree_id),
        root("s2", P1, a.worktree_id),
        root("s3", P2, b.worktree_id, {
          additional_workspace_ids: [P1],
          additional_worktree_ids: [a.worktree_id],
        }),
        root("s4", P1, null),
        root("s5", P1, null, { additional_workspace_ids: [P2] }),
      ],
      [a, b],
    );
    const groups = rowsFor({
      folders: [folder({ workspace_id: P1, name: "p1" }), folder({ workspace_id: P2, name: "p2" })],
      roots,
      activity: new Map<string, ChatActivity>([
        ["s1", "idle"],
        ["s2", "needs"],
        ["s3", "working"],
        ["s4", "working"],
      ]),
    });
    const [p1, p2] = groups;
    expect(p1?.rows[0]?.facts.chats).toEqual({ count: 3, waitingId: "s2", runningId: "s3" });
    expect(p1?.mainChats).toEqual({ count: 2, waitingId: null, runningId: "s4" });
    expect(p2?.mainChats).toEqual({ count: 1, waitingId: null, runningId: null });
  });

  test("a chat the activity map does not know counts as idle", () => {
    const a = tree({ branch: "a", name: "a" });
    const [group] = rowsFor({
      roots: rootsOf([root("s1", P1, a.worktree_id)], [a]),
      worktrees: [a],
    });
    expect(group?.rows[0]?.facts.chats).toEqual({ count: 1, waitingId: null, runningId: null });
    expect(group?.rows[0]?.stage).toBe("idle");
  });

  test("tree rows pass no git facts, so a trusted idle row offers Start chat", () => {
    const [group] = rowsFor({ worktrees: [tree({ branch: "a", name: "a" })] });
    expect(group?.rows[0]?.facts.git).toBeNull();
    expect(group?.rows[0]?.action).toEqual<PrimaryAction>({ kind: "start_chat" });
  });

  test("an untrusted project's rows offer Trust this project", () => {
    const [group] = rowsFor({
      folders: [folder({ workspace_id: P1, name: "a", policy: "existing_readonly" })],
      worktrees: [tree({ branch: "a", name: "a" })],
    });
    expect(group?.protection).toBeUndefined();
    expect(group?.rows[0]?.action).toEqual<PrimaryAction>({ kind: "trust" });
  });

  test.each([
    ["matched", "vault-1"],
    ["chosen", null],
  ] as const)("a project protected as %s offers no Trust", (protection, inherits_from) => {
    const identity = { established: false, git_root_oids: 0, inherits_from, probed_at: "" };
    const [group] = rowsFor({
      folders: [folder({ workspace_id: P1, name: "a", policy: "protected", identity })],
      worktrees: [tree({ branch: "a", name: "a" })],
    });
    expect(group).toMatchObject({ trusted: false, protection });
    expect(group?.rows[0]?.action).toEqual<PrimaryAction>({ kind: "none" });
  });

  test("a merged decision offers Clean up, and only a merged one", () => {
    const m = tree({ branch: "m", name: "m" });
    const n = tree({ branch: "n", name: "n" });
    const [group] = rowsFor({
      worktrees: [m, n],
      decisions: new Map([[P1, ok(decision(m, "merged", "remove"), decision(n, "not_merged"))]]),
    });
    expect(group?.rows.map((r) => [r.name, r.action.kind])).toEqual([
      ["m", "clean_up"],
      ["n", "start_chat"],
    ]);
  });

  test("a missing decision shows Missing with Remove from list", () => {
    const g = tree({ branch: "g", name: "g" });
    const [group] = rowsFor({
      worktrees: [g],
      decisions: new Map([[P1, ok(decision(g, "missing", "remove"))]]),
    });
    expect(group?.rows[0]).toMatchObject({ stage: "missing" });
    expect(group?.rows[0]?.action).toEqual<PrimaryAction>({ kind: "remove_from_list" });
  });

  test("the merged check reads ok, failed or unread per project", () => {
    const groups = rowsFor({
      folders: [
        folder({ workspace_id: P1, name: "a" }),
        folder({ workspace_id: P2, name: "b" }),
        folder({ workspace_id: VAULT, name: "c" }),
      ],
      decisions: new Map<string, DecisionRead>([
        [P1, ok()],
        [P2, { status: "failed", byWorktree: new Map() }],
      ]),
    });
    expect(groups.map((g) => g.mergedCheck)).toEqual(["ok", "failed", "unread"]);
  });

  describe("git health", () => {
    const ready = { name: "origin", state: "ready", ahead: 0, behind: 0 } as const;
    const gitOf = (row: HealthWorktreeJson, over: Partial<HealthRead> = {}) => {
      const wt = tree({ branch: "viki/x", name: "x", worktree_id: row.worktree_id });
      const [group] = rowsFor({ worktrees: [wt], health: healthOf([row], over) });
      return group?.rows[0];
    };
    const wtx = () => tree({ branch: "viki/x", name: "x" });

    test("without health a row has no git facts and is not unknown", () => {
      const [group] = rowsFor({ worktrees: [wtx()] });
      expect(group?.rows[0]).toMatchObject({ facts: { git: null }, gitUnknown: false });
      expect(group?.base).toBeNull();
      expect(group?.main).toBeNull();
    });

    test("a local base fills changes, ahead, behind and fast-forward", () => {
      const wt = wtx();
      const [group] = rowsFor({
        worktrees: [wt],
        health: healthOf([healthRow(wt, { changes: 2, base_ahead: 3, base_behind: 1 })]),
      });
      expect(group?.rows[0]?.facts.git).toEqual({
        changes: 2,
        committable: true,
        truncated: false,
        ahead: 3,
        behind: 1,
        conflicts: 0,
        operation: null,
        upstream: null,
        remote: false,
        fastForward: false,
        uncounted: false,
        base: "main",
        baseCopy: "local",
      });
      expect(group?.rows[0]?.gitUnknown).toBe(false);
    });

    test("fast-forward is a local base with nothing behind", () => {
      const wt = wtx();
      const [group] = rowsFor({
        worktrees: [wt],
        health: healthOf([healthRow(wt, { base_ahead: 2 })]),
      });
      expect(group?.rows[0]?.facts.git).toMatchObject({ fastForward: true });
      expect(group?.rows[0]?.action).toEqual<PrimaryAction>({ kind: "integrate", base: "main" });
    });

    test("a remote base is never a fast-forward and shows Update from base when behind", () => {
      const wt = wtx();
      const [group] = rowsFor({
        worktrees: [wt],
        health: healthOf([healthRow(wt, { base_ahead: 1, base_behind: 2 })], {
          base: { name: "origin/main", oid: OID_B, remote: "origin" },
        }),
      });
      expect(group?.rows[0]?.facts.git).toMatchObject({ fastForward: false, base: "origin/main" });
      expect(group?.base).toBe("origin/main");
      expect(group?.rows[0]?.action).toEqual<PrimaryAction>({ kind: "update_from_base" });
    });

    test("the branch's own remote copy fills upstream and remote", () => {
      const wt = wtx();
      const [group] = rowsFor({
        worktrees: [wt],
        health: healthOf([
          healthRow(wt, { base_ahead: 2, remote: { ...ready, ahead: 2, behind: 1 } }),
        ]),
      });
      expect(group?.rows[0]?.facts.git).toMatchObject({
        remote: true,
        upstream: { ahead: 2, behind: 1 },
      });
      expect(group?.rows[0]?.action).toEqual<PrimaryAction>({ kind: "sync" });
    });

    test("a ready remote never pushed has no upstream; an unsupported one has no remote", () => {
      const wt = wtx();
      const never = gitOf(healthRow(wt, { remote: { ...ready, ahead: null, behind: null } }))?.facts
        .git;
      expect(never).toMatchObject({ remote: true, upstream: null });
      const odd = gitOf(
        healthRow(wt, {
          remote: { name: "origin", state: "unsupported", ahead: null, behind: null },
        }),
      )?.facts.git;
      expect(odd).toMatchObject({ remote: false, upstream: null });
    });

    test("a null base leaves the commits uncounted", () => {
      const wt = wtx();
      const [group] = rowsFor({
        worktrees: [wt],
        health: healthOf([healthRow(wt, { base_ahead: null, base_behind: null })], { base: null }),
      });
      expect(group?.rows[0]?.facts.git).toMatchObject({
        uncounted: true,
        base: "",
        fastForward: false,
      });
      expect(group?.base).toBeNull();
    });

    test("a truncated change list or an operation is not committable", () => {
      const wt = wtx();
      expect(gitOf(healthRow(wt, { changes: 500, truncated: true }))?.facts.git?.committable).toBe(
        false,
      );
      expect(
        gitOf(healthRow(wt, { changes: 1, operation: "rebase" }))?.facts.git?.committable,
      ).toBe(false);
      const midMerge = gitOf(healthRow(wt, { changes: 500, truncated: true, operation: "merge" }));
      expect(midMerge?.facts.git?.truncated).toBe(true);
      expect(gitOf(healthRow(wt, { changes: 1, operation: "rebase" }))?.facts.git?.truncated).toBe(
        false,
      );
    });

    test("conflicts or an operation need you and offer Fix conflicts in chat", () => {
      const wt = wtx();
      const merging = gitOf(healthRow(wt, { conflicts: 2, operation: "merge" }));
      expect(merging).toMatchObject({ stage: "needs_you", gitUnknown: false });
      expect(merging?.action).toEqual<PrimaryAction>({ kind: "fix_conflicts" });
      expect(gitOf(healthRow(wt, { operation: "rebase" }))?.stage).toBe("needs_you");
    });

    test("a Bot's worktree ahead of its remote gets no Push, a plain one does", () => {
      const ahead = (id: string) => ({
        remote: { name: "origin", state: "ready", ahead: 2, behind: 0 } as const,
        worktree_id: id,
      });
      const plain = tree({ branch: "viki/p", name: "p" });
      const bot = tree({
        branch: "viki/b",
        name: "b",
        bot_copy: { kind: "task", bot_name: "Chief", title: null, released: false },
      });
      const [group] = rowsFor({
        worktrees: [plain, bot],
        health: healthOf([
          healthRow(plain, { ...ahead(plain.worktree_id), base_ahead: 2 }),
          healthRow(bot, { ...ahead(bot.worktree_id), base_ahead: 2 }),
        ]),
      });
      const byName = (name: string) => group?.rows.find((row) => row.name === name);
      expect(byName("p")?.action).toEqual<PrimaryAction>({ kind: "push", count: 2 });
      expect(byName("b")?.action).toEqual<PrimaryAction>({ kind: "start_chat" });
    });

    test("the group carries the base's remote, null for a local base", () => {
      const wt = wtx();
      const [local] = rowsFor({ worktrees: [wt], health: healthOf([healthRow(wt)]) });
      expect(local).toMatchObject({ base: "main", baseRemote: null });
      const [remote] = rowsFor({
        worktrees: [wt],
        health: healthOf([healthRow(wt)], {
          base: { name: "origin/main", oid: OID_B, remote: "origin" },
        }),
      });
      expect(remote).toMatchObject({ base: "origin/main", baseRemote: "origin" });
      expect(rowsFor({ worktrees: [wt] })[0]?.baseRemote).toBeNull();
    });

    test("a row with a health error has no facts and reads Git status unknown", () => {
      const wt = wtx();
      const [group] = rowsFor({
        worktrees: [wt],
        health: healthOf([{ worktree_id: wt.worktree_id, error: "git_failed" }]),
      });
      expect(group?.rows[0]).toMatchObject({ facts: { git: null }, gitUnknown: true });
    });

    test("a failed read marks every row unknown even though the last good facts are kept", () => {
      const wt = wtx();
      const [group] = rowsFor({
        worktrees: [wt],
        health: healthOf([healthRow(wt, { changes: 4 })], { status: "failed" }),
      });
      expect(group?.rows[0]).toMatchObject({ facts: { git: null }, gitUnknown: true });
      expect(group?.main).toBeNull();
    });

    test("a worktree the read did not list is not unknown, and one still creating is not either", () => {
      const listed = tree({ branch: "a", name: "a" });
      const fresh = tree({ branch: "b", name: "b" });
      const creating = tree({ branch: "c", name: "c", state: "creating" });
      const [group] = rowsFor({
        worktrees: [listed, fresh, creating],
        health: healthOf([
          healthRow(listed),
          { worktree_id: creating.worktree_id, error: "worktree_not_ready" },
        ]),
      });
      const by = (id: string) => group?.rows.find((row) => row.worktreeId === id);
      expect(by(fresh.worktree_id)).toMatchObject({ facts: { git: null }, gitUnknown: false });
      expect(by(creating.worktree_id)).toMatchObject({ facts: { git: null }, gitUnknown: false });
    });

    test("the group carries the base name and the main checkout's changes", () => {
      const [group] = rowsFor({
        worktrees: [],
        health: healthOf([], { main: { branch: "main", changes: 3, truncated: false } }),
      });
      expect(group?.base).toBe("main");
      expect(group?.main).toEqual({ branch: "main", changes: 3, truncated: false });
    });
  });

  describe("pending creations", () => {
    const pending = (over: Partial<PendingCreation> = {}): PendingCreation => ({
      id: "pending-1",
      workspaceId: P1,
      target: { workspaceId: P1, policyRevision: 3, rootPhysicalId: "phys-1" },
      form: { name: "issue-1" },
      phase: "setting_up",
      step: "create",
      error: null,
      ...over,
    });

    test("a pending row is Setting up with no button", () => {
      const [group] = rowsFor({ pending: [pending()] });
      expect(group?.rows).toHaveLength(1);
      expect(group?.rows[0]).toMatchObject({
        kind: "pending",
        key: "pending-1",
        pendingId: "pending-1",
        worktreeId: null,
        name: "issue-1",
        stage: "setting_up",
        error: null,
      });
      expect(group?.rows[0]?.action).toEqual<PrimaryAction>({ kind: "none" });
    });

    test("a pending row carries its step and its offline fetch info", () => {
      const fetch = { base: "origin/main", oid: "a".repeat(40) };
      const [group] = rowsFor({
        pending: [pending({ step: "fetch" }), pending({ id: "pending-2", step: "create", fetch })],
      });
      const byKey = (key: string) => group?.rows.find((row) => row.key === key);
      expect(byKey("pending-1")?.step).toBe("fetch");
      expect(byKey("pending-1")?.fetch).toBeUndefined();
      expect(byKey("pending-2")?.step).toBe("create");
      expect(byKey("pending-2")?.fetch).toEqual(fetch);
    });

    test("a failed creation needs you, offers Retry and carries its refusal code", () => {
      const [group] = rowsFor({ pending: [pending({ phase: "failed", error: "name_taken" })] });
      expect(group?.rows[0]).toMatchObject({ stage: "needs_you", error: "name_taken" });
      expect(group?.rows[0]?.action).toEqual<PrimaryAction>({ kind: "retry" });
    });

    test("a pending row sorts by its stage among the real rows", () => {
      const idle = tree({ branch: "i", name: "i" });
      const [group] = rowsFor({
        worktrees: [idle],
        pending: [pending({ id: "pending-2", phase: "failed", error: "x" }), pending()],
      });
      expect(group?.rows.map((r) => r.key)).toEqual(["pending-2", "pending-1", idle.worktree_id]);
    });

    test("a pending row for another project does not show here", () => {
      const groups = rowsFor({
        folders: [folder({ workspace_id: P1, name: "a" }), folder({ workspace_id: P2, name: "b" })],
        pending: [pending({ workspaceId: P2 })],
      });
      expect(groups.map((g) => g.rows.length)).toEqual([0, 1]);
    });
  });

  describe("pull requests", () => {
    const COMPARE = "https://github.com/o/r/compare/main...viki/pr?quick_pull=1";
    const remote = { name: "origin", state: "ready", ahead: null, behind: null } as const;
    const published = (wt: WorktreeJson, upstream: { ahead: number; behind: number } | null) =>
      healthRow(wt, {
        branch: wt.branch,
        base_ahead: 1,
        remote: {
          ...remote,
          ahead: upstream?.ahead ?? null,
          behind: upstream?.behind ?? null,
          compare_url: COMPARE,
        },
      });

    test("rows carry the worktree's branch, and its purpose as the title when it has one", () => {
      const a = tree({ branch: "viki/a", name: "alpha", purpose: "Fix the login redirect" });
      const b = tree({ branch: "viki/b", name: "beta", purpose: "" });
      const c = tree({ branch: "viki/c", name: "gamma" });
      const [group] = rowsFor({ worktrees: [a, b, c] });
      const by = (name: string) => group?.rows.find((r) => r.name === name)?.facts;
      expect(by("alpha")).toMatchObject({ branch: "viki/a", title: "Fix the login redirect" });
      expect(by("beta")).toMatchObject({ branch: "viki/b", title: "beta" });
      expect(by("gamma")).toMatchObject({ branch: "viki/c", title: "gamma" });
    });

    test("a pending creation has no branch or title to open a pull request from", () => {
      const [group] = rowsFor({
        pending: [
          {
            id: "pending-1",
            workspaceId: P1,
            target: { workspaceId: P1, policyRevision: 3, rootPhysicalId: "phys-1" },
            form: { name: "n", purpose: "p" },
            phase: "setting_up",
            error: null,
          },
        ],
      });
      expect(group?.rows[0]?.facts.branch).toBeUndefined();
      expect(group?.rows[0]?.facts.title).toBeUndefined();
    });

    test("without a pull read a row has no pull request facts", () => {
      const wt = tree({ branch: "viki/pr", name: "pr" });
      const [group] = rowsFor({ worktrees: [wt] });
      expect(group?.rows[0]?.facts.pr).toBeUndefined();
    });

    test("a read row carries its pull request, and a row the read left out is unread", () => {
      const wt = tree({ branch: "viki/pr", name: "pr" });
      const other = tree({ branch: "viki/other", name: "other" });
      const [group] = rowsFor({
        worktrees: [wt, other],
        pulls: pullsOf([pullRow(wt, { number: 7 })]),
      });
      expect(group?.rows.find((r) => r.name === "pr")?.facts.pr).toMatchObject({
        read: "ok",
        pull: { number: 7, state: "open", headMatches: true },
      });
      expect(group?.rows.find((r) => r.name === "other")?.facts.pr).toEqual({ read: "unread" });
    });

    test("row errors read as unread, and not_github says the folder is not on GitHub", () => {
      const a = tree({ branch: "viki/a", name: "a" });
      const b = tree({ branch: "viki/b", name: "b" });
      const [group] = rowsFor({
        worktrees: [a, b],
        pulls: pullsOf([
          { worktree_id: a.worktree_id, error: "not_listed" },
          { worktree_id: b.worktree_id, error: "not_github" },
        ]),
      });
      expect(group?.rows.map((r) => [r.name, r.facts.pr])).toEqual([
        ["a", { read: "unread" }],
        ["b", { read: "not_github" }],
      ]);
    });

    test("gh missing or signed out gives every row the page to open from its health row", () => {
      const wt = tree({ branch: "viki/pr", name: "pr", purpose: "Fix login" });
      for (const code of ["gh_missing", "gh_signed_out"] as const) {
        const [group] = rowsFor({
          worktrees: [wt],
          health: healthOf([published(wt, null)], { base: ORIGIN }),
          pulls: pullsOf([], { refusal: code }),
        });
        const row = group?.rows[0];
        expect(row?.facts.pr, code).toEqual({ read: code, compareUrl: COMPARE });
        expect(row?.action, code).toEqual({
          kind: "publish",
          via: "page",
          reason: code,
          compareUrl: COMPARE,
        });
      }
    });

    test("gh missing without a compare link falls back to the chat button", () => {
      const wt = tree({ branch: "viki/pr", name: "pr" });
      const [group] = rowsFor({
        worktrees: [wt],
        health: healthOf([healthRow(wt, { base_ahead: 1, remote })]),
        pulls: pullsOf([], { refusal: "gh_missing" }),
      });
      expect(group?.rows[0]?.facts.pr).toEqual({ read: "gh_missing", compareUrl: null });
      expect(group?.rows[0]?.action).toEqual({ kind: "start_chat" });
    });

    test("an unpublished branch with a good read offers Publish, titled by its purpose", () => {
      const wt = tree({ branch: "viki/pr", name: "pr", purpose: "Fix login" });
      const [group] = rowsFor({
        worktrees: [wt],
        health: healthOf([published(wt, null)], { base: ORIGIN }),
        pulls: pullsOf([pullRow(wt, null, false)]),
      });
      expect(group?.rows[0]?.action).toEqual({
        kind: "publish",
        via: "gh",
        branch: "viki/pr",
        base: "origin/main",
        title: "Fix login",
      });
    });

    test.each([
      ["with no copy from the remote", { name: "origin/feature", oid: null, remote: "origin" }],
      ["of this computer only", { name: "feature", oid: OID_B, remote: null }],
    ])("commits on a base %s show, with no pull request offered into it", (_name, base) => {
      const wt = tree({ branch: "viki/pr", name: "pr" });
      for (const upstream of [null, { ahead: 0, behind: 0 }]) {
        const [group] = rowsFor({
          worktrees: [wt],
          health: healthOf([published(wt, upstream)], { base }),
          pulls: pullsOf([pullRow(wt, null, false)]),
        });
        expect(group?.rows[0]?.facts.git).toMatchObject({ ahead: 1, base: "feature" });
        expect(group?.rows[0]?.action).toEqual({ kind: "start_chat" });
      }
    });

    test("a pushed branch with no pull request offers Open draft PR, titled by its name", () => {
      const wt = tree({ branch: "viki/pr", name: "pr" });
      const [group] = rowsFor({
        worktrees: [wt],
        health: healthOf([published(wt, { ahead: 0, behind: 0 })], { base: ORIGIN }),
        pulls: pullsOf([pullRow(wt, null, false)]),
      });
      expect(group?.rows[0]?.action).toEqual({
        kind: "open_draft",
        via: "gh",
        branch: "viki/pr",
        base: "origin/main",
        title: "pr",
      });
    });

    test("a ready pull request is Ready to merge with the Merge button at its head", () => {
      const wt = tree({ branch: "viki/pr", name: "pr" });
      const [group] = rowsFor({
        worktrees: [wt],
        health: healthOf([published(wt, { ahead: 0, behind: 0 })], { base: ORIGIN }),
        pulls: pullsOf([pullRow(wt)]),
      });
      expect(group?.rows[0]).toMatchObject({
        stage: "ready_to_merge",
        action: { kind: "merge", number: 41, headOid: HEAD },
      });
    });

    test("a merged pull request at the head makes the row merged; at another head it does not", () => {
      const wt = tree({ branch: "viki/pr", name: "pr" });
      const at = rowsFor({
        worktrees: [wt],
        pulls: pullsOf([pullRow(wt, { state: "MERGED" })]),
      })[0]?.rows[0];
      expect(at).toMatchObject({ stage: "merged", action: { kind: "clean_up" } });
      expect(at?.facts.merged).toBe(true);
      const elsewhere = rowsFor({
        worktrees: [wt],
        pulls: pullsOf([pullRow(wt, { state: "MERGED" }, false)]),
      })[0]?.rows[0];
      expect(elsewhere?.facts.merged).toBe(false);
      expect(elsewhere?.stage).toBe("idle");
    });

    test.each([
      ["changes", { changes: 1 }, { stage: "idle", action: { kind: "commit" } }],
      ["a conflict", { changes: 1, conflicts: 1 }, { stage: "needs_you" }],
      ["another commit", { head_oid: OID_B }, { stage: "idle" }],
      ["nothing new", {}, { stage: "merged", action: { kind: "clean_up" } }],
    ])("a merged pull request beside a worktree with %s", (_name, over, shown) => {
      const wt = tree({ branch: "viki/pr", name: "pr" });
      const [group] = rowsFor({
        worktrees: [wt],
        health: healthOf([healthRow(wt, { head_oid: HEAD, remote, ...over })], { base: ORIGIN }),
        pulls: pullsOf([pullRow(wt, { state: "MERGED" })]),
      });
      expect(group?.rows[0]).toMatchObject(shown);
    });

    test("an adopted worktree whose pull request merged is removed, never cleaned up", () => {
      const wt = tree({ branch: "viki/pr", name: "pr", origin: "adopted" });
      const [group] = rowsFor({
        worktrees: [wt],
        pulls: pullsOf([pullRow(wt, { state: "MERGED" })]),
      });
      expect(group?.rows[0]).toMatchObject({
        stage: "merged",
        action: { kind: "remove_worktree" },
      });
    });

    test("the cleanup plan's merged verdict still makes a row merged with no pull read", () => {
      const wt = tree({ branch: "viki/pr", name: "pr" });
      const [group] = rowsFor({
        worktrees: [wt],
        decisions: new Map([[P1, ok(decision(wt, "merged", "remove"))]]),
      });
      expect(group?.rows[0]?.facts.merged).toBe(true);
    });

    test("a Bot's worktree never gets a pull request button", () => {
      const wt = tree({
        branch: "viki/pr",
        name: "pr",
        bot_copy: { kind: "task", bot_name: "Chief", title: null, released: false },
      });
      const [group] = rowsFor({
        worktrees: [wt],
        health: healthOf([published(wt, { ahead: 0, behind: 0 })], { base: ORIGIN }),
        pulls: pullsOf([pullRow(wt)]),
      });
      expect(group?.rows[0]?.action.kind).not.toBe("merge");
    });

    test("a Bot's worktree with a card link and a ready pull request gets Merge, a plain Bot's does not", () => {
      const copy = { kind: "task", bot_name: "Chief", title: null, released: false } as const;
      const card = tree({
        branch: "viki/card",
        name: "card",
        card: { vault_id: "v", ref: "kanban/x.md" },
        bot_copy: copy,
      });
      const plain = tree({ branch: "viki/plain", name: "plain", bot_copy: copy });
      const [group] = rowsFor({
        worktrees: [card, plain],
        health: healthOf([
          published(card, { ahead: 0, behind: 0 }),
          published(plain, { ahead: 0, behind: 0 }),
        ]),
        pulls: pullsOf([pullRow(card), pullRow(plain)]),
      });
      const byName = (name: string) => group?.rows.find((row) => row.name === name);
      expect(byName("card")?.facts).toMatchObject({ bot: true, card: true });
      expect(byName("card")?.action).toEqual<PrimaryAction>({
        kind: "merge",
        number: 41,
        headOid: HEAD,
      });
      expect(byName("plain")?.facts.card).toBeFalsy();
      expect(byName("plain")?.action.kind).not.toBe("merge");
    });

    test("a card copy that was never pushed or has no pull request gets Open card, a plain Bot's does not", () => {
      const copy = { kind: "task", bot_name: "Chief", title: null, released: false } as const;
      const card = tree({
        branch: "viki/card",
        name: "card",
        card: { vault_id: "v", ref: "kanban/x.md" },
        bot_copy: copy,
      });
      const plain = tree({ branch: "viki/plain", name: "plain", bot_copy: copy });
      const read = (upstream: { ahead: number; behind: number } | null) =>
        rowsFor({
          worktrees: [card, plain],
          health: healthOf([published(card, upstream), published(plain, upstream)]),
          pulls: pullsOf([pullRow(card, null, false), pullRow(plain, null, false)]),
        })[0];
      for (const upstream of [null, { ahead: 0, behind: 0 }]) {
        const group = read(upstream);
        const byName = (name: string) => group?.rows.find((row) => row.name === name);
        expect(byName("card")?.action, JSON.stringify(upstream)).toEqual<PrimaryAction>({
          kind: "open_card",
        });
        expect(byName("plain")?.action.kind, JSON.stringify(upstream)).toBe("start_chat");
      }
    });

    test("a worktree linked to a card but not a Bot copy is an ordinary row", () => {
      const wt = tree({
        branch: "viki/pr",
        name: "pr",
        card: { vault_id: "v", ref: "kanban/x.md" },
      });
      const [group] = rowsFor({
        worktrees: [wt],
        health: healthOf([published(wt, null)], { base: ORIGIN }),
        pulls: pullsOf([pullRow(wt, null, false)]),
      });
      expect(group?.rows[0]?.facts.bot).toBe(false);
      expect(group?.rows[0]?.action.kind).toBe("publish");
    });
  });
});

describe("projectsSummary", () => {
  function groups(): ProjectGroup[] {
    const wait = tree({ branch: "w", name: "wait" });
    const wait2 = tree({ branch: "w2", name: "wait2" });
    const done = tree({ branch: "d", name: "done" });
    const run = tree({ branch: "r", name: "run" });
    return rowsFor({
      roots: rootsOf(
        [
          root("s1", P1, wait.worktree_id),
          root("s2", P1, wait2.worktree_id),
          root("s3", P1, run.worktree_id),
        ],
        [wait, wait2, done, run],
      ),
      activity: new Map<string, ChatActivity>([
        ["s1", "needs"],
        ["s2", "needs"],
        ["s3", "working"],
      ]),
      decisions: new Map([[P1, ok(decision(done, "merged", "remove"))]]),
    });
  }

  test("counts the stages and names the first next action", () => {
    const summary = projectsSummary(groups());
    expect(summary).toMatchObject({ needsYou: 2, merged: 1, working: 1 });
    expect(summary.next).toMatchObject({ name: "wait", action: { kind: "answer_in_chat" } });
    expect(summaryLine(summary)).toBe("2 need you · 1 merged · 1 working");
  });

  test("counts the rows that are ready to merge", () => {
    const a = tree({ branch: "a", name: "a" });
    const b = tree({ branch: "b", name: "b" });
    const c = tree({ branch: "c", name: "c" });
    const summary = projectsSummary(
      rowsFor({
        worktrees: [a, b, c],
        pulls: pullsOf([
          pullRow(a),
          pullRow(b, { number: 42 }),
          pullRow(c, { review_decision: "REVIEW_REQUIRED" }),
        ]),
      }),
    );
    expect(summary).toMatchObject({ readyToMerge: 2, needsYou: 0, merged: 0, working: 0 });
    expect(summaryLine(summary)).toBe("2 ready to merge");
  });

  test("with nothing needing you, a ready row's Merge is the next action", () => {
    const a = tree({ branch: "a", name: "a" });
    const pushed = {
      name: "origin",
      state: "ready",
      ahead: 0,
      behind: 0,
      compare_url: null,
    } as const;
    const summary = projectsSummary(
      rowsFor({
        worktrees: [a],
        health: healthOf([healthRow(a, { base_ahead: 1, remote: pushed })], {
          base: { name: "origin/main", oid: OID_B, remote: "origin" },
        }),
        pulls: pullsOf([pullRow(a, { number: 42 })]),
      }),
    );
    expect(summary.next).toMatchObject({ name: "a", action: { kind: "merge", number: 42 } });
    expect(nextLine(summary)).toBe("Next: Merge #42, a");
  });

  test("with a merged row first, the next action is Clean up", () => {
    const done = tree({ branch: "d", name: "done" });
    const summary = projectsSummary(
      rowsFor({
        worktrees: [done],
        decisions: new Map([[P1, ok(decision(done, "merged", "remove"))]]),
      }),
    );
    expect(summary.next).toMatchObject({ name: "done", action: { kind: "clean_up" } });
  });

  test("with nothing to do the line is quiet and there is no next action", () => {
    const summary = projectsSummary(rowsFor({ worktrees: [tree({ branch: "i", name: "i" })] }));
    expect(summary).toMatchObject({
      needsYou: 0,
      merged: 0,
      readyToMerge: 0,
      working: 0,
      next: null,
    });
    expect(summaryLine(summary)).toBe("Nothing needs you.");
  });

  test("a row still setting up is never the next action", () => {
    const summary = projectsSummary(
      rowsFor({
        pending: [
          {
            id: "pending-1",
            workspaceId: P1,
            target: { workspaceId: P1, policyRevision: 3, rootPhysicalId: "phys-1" },
            form: { name: "n" },
            phase: "setting_up",
            error: null,
          },
        ],
      }),
    );
    expect(summary.next).toBeNull();
  });
});

describe("words", () => {
  test("every stage and every action kind has a label; setting up has no button", () => {
    for (const s of STAGE_ORDER) expect(stageLabel(s).length).toBeGreaterThan(0);
    const kinds: PrimaryAction[] = [
      { kind: "trust" },
      { kind: "retry" },
      { kind: "remove_from_list" },
      { kind: "clean_up" },
      { kind: "answer_in_chat" },
      { kind: "open_chat" },
      { kind: "commit" },
      { kind: "commit_in_chat" },
      { kind: "start_chat" },
      { kind: "integrate", base: "main" },
    ];
    for (const action of kinds) expect(actionLabel(action).length, action.kind).toBeGreaterThan(0);
    expect(actionLabel({ kind: "none" })).toBe("");
    expect(actionLabel({ kind: "integrate", base: "main" })).toBe("Integrate into main");
    expect(actionLabel({ kind: "commit" })).toBe("Commit…");
    expect(actionLabel({ kind: "push", count: 3 })).toBe("Push 3 commits");
    expect(actionLabel({ kind: "push", count: 1 })).toBe("Push 1 commit");
    expect(actionLabel({ kind: "sync" })).toBe("Sync");
  });

  test("the pull request kinds read through the catalog's keys", () => {
    const gh = { via: "gh", branch: "viki/pr", base: "main", title: "Fix login" } as const;
    const page = {
      via: "page",
      reason: "gh_missing",
      compareUrl: "https://github.com/o/r/compare/main...viki/pr?quick_pull=1",
    } as const;
    const label = (action: PrimaryAction) => actionLabel(action);
    expect(label({ kind: "publish", ...gh })).toBe("Publish draft PR");
    expect(label({ kind: "publish", ...page })).toBe("Push, then open on GitHub");
    expect(label({ kind: "open_draft", ...gh })).toBe("Open draft PR");
    expect(label({ kind: "open_draft", ...page })).toBe("Open on GitHub");
    expect(label({ kind: "mark_ready", number: 41 })).toBe("Mark ready for review");
    expect(label({ kind: "merge", number: 41, headOid: HEAD })).toBe("Merge #41");
    expect(label({ kind: "remove_worktree" })).toBe("Remove worktree");
    expect(label({ kind: "send_failures", number: 41 })).toBe("Send failures to chat");
    expect(label({ kind: "send_review", number: 41 })).toBe("Send review to chat");
    expect(label({ kind: "waiting_checks" })).toBe("Waiting for checks");
    expect(label({ kind: "waiting_review" })).toBe("Waiting for review");
  });

  test("the five refusals of New worktree read as the design words", () => {
    expect(createRefusalText("trust_required")).toBe("Trust this project first.");
    expect(createRefusalText("name_taken")).toBe(
      "That name was used before in this project. Choose another.",
    );
    expect(createRefusalText("worktree_limit")).toBe(
      "VIKI Agent keeps at most 32 worktrees. Remove one first.",
    );
    expect(createRefusalText("low_disk")).toBe("Less than 5 GB free in the work home.");
    expect(createRefusalText("branch_exists")).toBe("A branch with that name already exists.");
  });

  test("the other codes a named create answers have their own words", () => {
    expect(createRefusalText("ref_not_found")).toBe("Can't find that branch or commit.");
    expect(createRefusalText("invalid_base")).toBe(
      "VIKI Agent can't start from a branch with this name. It can use names with letters, numbers, and . _ - / (up to 100 characters).",
    );
    expect(createRefusalText("invalid_purpose")).toBe(
      "Keep the purpose to 200 characters or fewer.",
    );
    for (const code of ["root_unavailable", "workspace_changed"])
      expect(createRefusalText(code), code).toBe(en["projects.refusal.folder_changed"]);
    for (const code of ["not_repository", "not_repository_root"])
      expect(createRefusalText(code), code).toBe(en["projects.refusal.top_folder"]);
    for (const code of ["git_failed", "git_unavailable", "git_common_unavailable", "git_other"])
      expect(createRefusalText(code), code).toBe(en["projects.refusal.git"]);
  });

  test("the session limit reads in the limit's own words", () => {
    expect(createRefusalText("too_many_sessions")).toBe(en["worktrees.refusal.too_many_sessions"]);
  });

  test("an unknown code reads the generic refusal", () => {
    expect(createRefusalText("something_new")).toBe(en["projects.refusal.other"]);
    expect(createRefusalText(null)).toBe(en["projects.refusal.other"]);
  });

  test("a kept reason shows the cleanup words", () => {
    const wt = tree({ branch: "a" });
    expect(keptReasonText(decision(wt, "dirty"))).toBe("It has uncommitted changes.");
    // Just after midnight here, whatever day it is in UTC.
    const local = new Date(2026, 11, 26, 0, 30).toISOString();
    expect(keptReasonText({ ...decision(wt, "recent"), eligible_at: local })).toContain(
      "2026-12-26",
    );
    expect(keptReasonText(decision(wt, "pr_open"))).toBe("Its pull request is still open.");
  });

  test("the catalog holds no retired word", () => {
    const retired = [
      /workspace/i,
      /code folder/i,
      /workbench/i,
      /code view/i,
      /ticked/i,
      /folder group/i,
      /task across folders/i,
      /bot code copy/i,
    ];
    const rows = Object.entries(en).filter(([key]) => key.startsWith("projects."));
    expect(rows.length).toBeGreaterThan(80);
    for (const [key, value] of rows) {
      for (const word of retired) expect(word.test(value), `${key}: ${value}`).toBe(false);
    }
  });
});

test.each(["creating", "ready"] as const)(
  "a worktree being made is listed once, as its pending row (%s)",
  (state) => {
    // `ready` while its include files are still copied: the create has not answered yet.
    const making = tree({ branch: "viki/new", name: "new", state });
    const entry: PendingCreation = {
      id: "pending-1",
      workspaceId: P1,
      target: { workspaceId: P1, policyRevision: 3, rootPhysicalId: "phys-1" },
      form: { name: "new" },
      phase: "setting_up",
      error: null,
    };
    const [group] = rowsFor({ worktrees: [making], pending: [entry] });
    expect(group?.rows.map((row) => row.kind)).toEqual(["pending"]);
  },
);

describe("createProjectsStore", () => {
  interface Deferred<T> {
    resolve(value: T): void;
    reject(error: unknown): void;
    signal: AbortSignal | undefined;
  }
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 30; i++) await Promise.resolve();
  };

  function deferred<T>(list: Deferred<T>[]) {
    return (...args: unknown[]) =>
      new Promise<T>((resolve, reject) => {
        const last = args.at(-1);
        list.push({ resolve, reject, signal: last instanceof AbortSignal ? last : undefined });
      });
  }

  function setup(wts: WorktreeJson[] = [], opts: { cleanup?: DecisionJson[] } = {}) {
    const calls = {
      roots: vi.fn(async () => ({ roots: [] as SessionRootJson[], truncated: false })),
      worktrees: vi.fn(async () => ({ worktrees: wts, truncated: false })),
      cleanup: vi.fn(async (_id: string) => opts.cleanup ?? []),
      create: vi.fn(async (_id: string, _body: unknown) =>
        tree({ branch: "viki/made", name: "made" }),
      ),
    };
    const armed = new Map<number, { callback: () => void; ms: number }>();
    let next = 1;
    const timers = {
      set: vi.fn((callback: () => void, ms: number) => {
        const handle = next++;
        armed.set(handle, {
          callback: () => {
            armed.delete(handle);
            callback();
          },
          ms,
        });
        return handle;
      }),
      clear: vi.fn((handle: number) => {
        armed.delete(handle);
      }),
    };
    const store = createProjectsStore(calls as unknown as RootsApi, { timers });
    return { store, calls, armed, timers };
  }

  beforeEach(() => {
    resetRoots();
  });
  afterEach(() => {
    resetRoots();
  });

  test("starts idle with no pending creation and no decisions", () => {
    const { store } = setup();
    expect(store.getSnapshot()).toEqual({
      status: "idle",
      pending: [],
      decisions: new Map(),
      health: new Map(),
      pulls: new Map(),
      storage: { status: "unread", data: null },
    });
  });

  test("start reads the roots and each project's merge plan at once, then re-arms 60 s", async () => {
    const wt = tree({ branch: "a", name: "a" });
    const { store, calls, armed, timers } = setup([wt], {
      cleanup: [decision(wt, "merged", "remove")],
    });
    store.start([P1, P2]);
    expect(store.getSnapshot().status).toBe("loading");
    await flush();
    expect(store.getSnapshot().status).toBe("ready");
    expect(calls.cleanup.mock.calls.map((c) => c[0]).sort()).toEqual([P1, P2]);
    expect(store.getSnapshot().decisions.get(P1)?.byWorktree.get(wt.worktree_id)?.reason).toBe(
      "merged",
    );
    expect(timers.set).toHaveBeenCalledTimes(1);
    expect(timers.set).toHaveBeenLastCalledWith(expect.any(Function), 60_000);
    const { result } = readRoots();
    expect(result.worktrees).toEqual([wt]);
    expect(result.loaded).toBe(true);

    // The timer reads the roots again but never the merge plan (design D-3).
    [...armed.values()][0]?.callback();
    await flush();
    expect(calls.worktrees).toHaveBeenCalledTimes(2);
    expect(calls.cleanup).toHaveBeenCalledTimes(2);
  });

  test("start twice does nothing; refresh while stopped does nothing", async () => {
    const { store, calls } = setup();
    store.refresh([P1]);
    await flush();
    expect(calls.roots).not.toHaveBeenCalled();
    store.start([P1]);
    store.start([P1]);
    await flush();
    expect(calls.roots).toHaveBeenCalledTimes(1);
  });

  test("refresh reads the roots and the merge plan again", async () => {
    const { store, calls } = setup();
    store.start([P1]);
    await flush();
    store.refresh([P1, P2]);
    await flush();
    expect(calls.roots).toHaveBeenCalledTimes(2);
    expect(calls.cleanup).toHaveBeenCalledTimes(3);
  });

  test("a refresh asked while a read runs is folded into one read after it", async () => {
    const pending: Deferred<{ roots: SessionRootJson[]; truncated: boolean }>[] = [];
    const calls = {
      roots: vi.fn(deferred(pending)),
      worktrees: vi.fn(async () => ({ worktrees: [], truncated: false })),
      cleanup: vi.fn(async () => []),
    };
    const store = createProjectsStore(calls as unknown as RootsApi, {
      timers: { set: () => 1, clear: () => undefined },
    });
    store.start([]);
    store.refresh([]);
    store.refresh([]);
    expect(calls.roots).toHaveBeenCalledTimes(1);
    pending[0]?.resolve({ roots: [], truncated: false });
    await flush();
    expect(calls.roots).toHaveBeenCalledTimes(2);
    pending[1]?.resolve({ roots: [], truncated: false });
    await flush();
    expect(calls.roots).toHaveBeenCalledTimes(2);
  });

  test("a failed read keeps the rows on screen and says error; the next read clears it", async () => {
    const wt = tree({ branch: "a", name: "a" });
    const { store, calls } = setup([wt]);
    store.start([]);
    await flush();
    calls.roots.mockRejectedValueOnce(new RootsApiError("unavailable"));
    store.refresh([]);
    await flush();
    expect(store.getSnapshot().status).toBe("error");
    const { result } = readRoots();
    expect(result.worktrees).toEqual([wt]);
    store.refresh([]);
    await flush();
    expect(store.getSnapshot().status).toBe("ready");
  });

  test("a failed first read says error and still re-arms", async () => {
    const { store, calls, timers } = setup();
    calls.roots.mockRejectedValueOnce(new Error("boom"));
    store.start([]);
    await flush();
    expect(store.getSnapshot().status).toBe("error");
    expect(timers.set).toHaveBeenCalledTimes(1);
  });

  test("stop aborts the read, clears the timer and drops the answer", async () => {
    const pending: Deferred<{ roots: SessionRootJson[]; truncated: boolean }>[] = [];
    const calls = {
      roots: vi.fn(deferred(pending)),
      worktrees: vi.fn(async () => ({ worktrees: [], truncated: false })),
      cleanup: vi.fn(async () => []),
    };
    const timers = { set: vi.fn(() => 7), clear: vi.fn() };
    const store = createProjectsStore(calls as unknown as RootsApi, { timers });
    store.start([]);
    store.stop();
    expect(store.getSnapshot().status).toBe("idle");
    pending[0]?.resolve({ roots: [], truncated: false });
    await flush();
    expect(store.getSnapshot().status).toBe("idle");
    expect(timers.set).not.toHaveBeenCalled();
  });

  test("stop clears an armed timer", async () => {
    const { store, timers } = setup();
    store.start([]);
    await flush();
    store.stop();
    expect(timers.clear).toHaveBeenCalledTimes(1);
  });

  test("the newest merge-plan read of a project wins, whatever order the answers come", async () => {
    const wt = tree({ branch: "a", name: "a" });
    const reads: Deferred<DecisionJson[]>[] = [];
    const calls = {
      roots: vi.fn(async () => ({ roots: [], truncated: false })),
      worktrees: vi.fn(async () => ({ worktrees: [], truncated: false })),
      cleanup: vi.fn(deferred(reads)),
    };
    const store = createProjectsStore(calls as unknown as RootsApi, {
      timers: { set: () => 1, clear: () => undefined },
    });
    store.start([P1]);
    await flush();
    store.refresh([P1]);
    await flush();
    expect(reads).toHaveLength(2);
    reads[1]?.resolve([decision(wt, "merged", "remove")]);
    await flush();
    reads[0]?.resolve([decision(wt, "dirty")]);
    await flush();
    expect(store.getSnapshot().decisions.get(P1)?.byWorktree.get(wt.worktree_id)?.reason).toBe(
      "merged",
    );
  });

  test("start reads at most two cleanup plans at once; stop drops the waiting ones", async () => {
    const reads: Deferred<DecisionJson[]>[] = [];
    const { store, calls } = setup();
    calls.cleanup.mockImplementation(deferred(reads));
    store.start([P1, P2, VAULT]);
    await flush();
    expect(calls.cleanup.mock.calls.map((c) => c[0])).toEqual([P1, P2]);
    expect(calls.worktrees).toHaveBeenCalledTimes(1);
    reads[0]?.resolve([]);
    await flush();
    expect(calls.cleanup.mock.calls.map((c) => c[0])).toEqual([P1, P2, VAULT]);
    store.refresh([P1, P2, VAULT]);
    store.stop();
    reads[1]?.resolve([]);
    await flush();
    expect(calls.cleanup).toHaveBeenCalledTimes(3);
  });

  test("a waiting cleanup plan of a project no longer listed is not read", async () => {
    const reads: Deferred<DecisionJson[]>[] = [];
    const { store, calls } = setup();
    calls.cleanup.mockImplementation(deferred(reads));
    store.start([P1, P2, VAULT]);
    store.refresh([P1, P2]);
    for (let i = 0; i < 4; i++) {
      reads[i]?.resolve([]);
      await flush();
    }
    expect(calls.cleanup.mock.calls.map((c) => c[0])).toEqual([P1, P2, P1, P2]);
  });

  test.each<[string, Partial<HealthWorktreeJson>]>([
    ["shows changes", { changes: 2 }],
    ["shows a conflict", { conflicts: 1 }],
    ["shows a running rebase", { operation: "rebase" }],
    ["is at another head", { head_oid: "d".repeat(40) }],
  ])("a merged verdict is dropped once a newer health read %s", async (_, later) => {
    const wt = tree({ branch: "a", name: "a" });
    let row = healthRow(wt, { head_oid: HEAD });
    const sync = {
      health: vi.fn(async () => ({
        workspace_id: P1,
        base: null,
        main: null,
        worktrees: [row],
      })),
    };
    const calls = {
      roots: vi.fn(async () => ({ roots: [], truncated: false })),
      worktrees: vi.fn(async () => ({ worktrees: [wt], truncated: false })),
      cleanup: vi.fn(async () => [decision(wt, "merged", "remove")]),
    };
    const store = createProjectsStore(calls as unknown as RootsApi, {
      timers: { set: () => 1, clear: () => undefined },
      sync: sync as unknown as SyncApi,
    });
    const verdict = () => store.getSnapshot().decisions.get(P1)?.byWorktree.get(wt.worktree_id);
    store.start([P1]);
    await flush();
    expect(verdict()?.reason).toBe("merged");
    row = healthRow(wt, { head_oid: HEAD, ...later });
    store.gitChanged(P1);
    await flush();
    expect(verdict()).toBeUndefined();
  });

  test("a kept row's merged mark is dropped once a newer health read is at another head", async () => {
    const wt = tree({ branch: "a", name: "a" });
    let row = healthRow(wt, { head_oid: HEAD });
    const sync = {
      health: vi.fn(async () => ({ workspace_id: P1, base: null, main: null, worktrees: [row] })),
    };
    const calls = {
      roots: vi.fn(async () => ({ roots: [], truncated: false })),
      worktrees: vi.fn(async () => ({ worktrees: [wt], truncated: false })),
      cleanup: vi.fn(async () => [{ ...decision(wt, "pinned"), merged: true, merged_pr: 4 }]),
    };
    const store = createProjectsStore(calls as unknown as RootsApi, {
      timers: { set: () => 1, clear: () => undefined },
      sync: sync as unknown as SyncApi,
    });
    const mark = () => store.getSnapshot().decisions.get(P1)?.byWorktree.get(wt.worktree_id);
    store.start([P1]);
    await flush();
    row = healthRow(wt, { head_oid: HEAD, changes: 2 });
    store.gitChanged(P1);
    await flush();
    expect(mark()).toMatchObject({ reason: "pinned", merged: true, merged_pr: 4 });
    row = healthRow(wt, { head_oid: "d".repeat(40) });
    store.gitChanged(P1);
    await flush();
    expect(mark()).toMatchObject({ reason: "pinned", merged: null, merged_pr: null });
  });

  test("a failed merge-plan read marks that project failed and keeps what it knew", async () => {
    const wt = tree({ branch: "a", name: "a" });
    const { store, calls } = setup([wt], { cleanup: [decision(wt, "merged", "remove")] });
    store.start([P1, P2]);
    await flush();
    calls.cleanup.mockImplementation(async (id: string) => {
      if (id === P1) throw new RootsApiError("unavailable");
      return [];
    });
    store.refresh([P1, P2]);
    await flush();
    const decisions = store.getSnapshot().decisions;
    expect(decisions.get(P1)?.status).toBe("failed");
    expect(decisions.get(P1)?.byWorktree.get(wt.worktree_id)?.reason).toBe("merged");
    expect(decisions.get(P2)?.status).toBe("ok");
  });

  describe("create", () => {
    const target = { workspaceId: P1, policyRevision: 3, rootPhysicalId: "phys-1" };

    test("shows a pending row at once, sends the named body, then notes the worktree and drops the pending row", async () => {
      const made = tree({ branch: "viki/fix-login", name: "fix-login" });
      const { store, calls } = setup();
      calls.create.mockResolvedValueOnce(made);
      const done = store.create(target, {
        name: "fix-login",
        base: "main",
        purpose: "Fix login",
        firstMessage: "Fix the redirect loop.",
      });
      expect(store.getSnapshot().pending).toEqual([
        {
          id: "pending-1",
          workspaceId: P1,
          target,
          form: {
            name: "fix-login",
            base: "main",
            purpose: "Fix login",
            firstMessage: "Fix the redirect loop.",
          },
          phase: "setting_up",
          step: "create",
          error: null,
        },
      ]);
      expect(calls.create).toHaveBeenCalledWith(P1, {
        policy_revision: 3,
        root_physical_id: "phys-1",
        name: "fix-login",
        base: "main",
        purpose: "Fix login",
      });
      expect(await done).toEqual(made);
      expect(store.getSnapshot().pending).toEqual([]);
      const { result } = readRoots();
      expect(result.worktrees).toEqual([made]);
    });

    test("leaves out fields the form did not fill and never sends the first message", async () => {
      const { store, calls } = setup();
      await store.create(target, { name: "n", branch: "", firstMessage: "hello" });
      const body = calls.create.mock.calls[0]?.[1];
      expect(body).toEqual({ policy_revision: 3, root_physical_id: "phys-1", name: "n" });
    });

    test("a refusal keeps the pending row as failed with its code and the form for Retry", async () => {
      const { store, calls } = setup();
      calls.create.mockRejectedValueOnce(new RootsApiError("name_taken"));
      const result = await store.create(target, { name: "n", purpose: "p" });
      expect(result).toBeNull();
      expect(store.getSnapshot().pending).toEqual([
        expect.objectContaining({
          phase: "failed",
          error: "name_taken",
          form: { name: "n", purpose: "p" },
        }),
      ]);
    });

    test("an answer that is not a refusal reads as unavailable", async () => {
      const { store, calls } = setup();
      calls.create.mockRejectedValueOnce(new Error("network"));
      await store.create(target, { name: "n" });
      expect(store.getSnapshot().pending[0]?.error).toBe("unavailable");
    });

    test("a create whose answer never came is made when the list has its worktree", async () => {
      const made = tree({ branch: "viki/n", name: "n", created_at: "2026-12-01T00:00:00.000Z" });
      const { calls } = setup([made]);
      calls.create.mockRejectedValue(new TypeError("network"));
      const store = createProjectsStore(calls as unknown as RootsApi, {
        now: () => Date.parse(made.created_at),
      });
      expect(await store.create(target, { name: "n", firstMessage: "go" })).toEqual(made);
      expect(store.getSnapshot().pending).toEqual([]);
    });

    test("a create with no answer waits while the server still makes the worktree", async () => {
      const made = tree({ branch: "viki/n", name: "n", state: "creating" });
      const listed = [made];
      const { calls, armed, timers } = setup(listed);
      calls.create.mockRejectedValue(new RootsApiError("unavailable"));
      const store = createProjectsStore(calls as unknown as RootsApi, {
        timers,
        now: () => Date.parse(made.created_at),
      });
      store.start([]);
      const answer = store.create(target, { name: "n", base: "dev" });
      await flush();
      expect(store.getSnapshot().pending[0]?.phase).toBe("setting_up");
      listed[0] = { ...made, state: "ready" };
      [...armed.values()][0]?.callback();
      expect(await answer).toMatchObject({ worktree_id: made.worktree_id, state: "ready" });
      expect(store.getSnapshot().pending).toEqual([]);
    });

    test("an older worktree of the name does not make an unanswered create succeed", async () => {
      const older = tree({ branch: "viki/n", name: "n" });
      const { calls } = setup([older]);
      calls.create.mockRejectedValue(new RootsApiError("unavailable"));
      const store = createProjectsStore(calls as unknown as RootsApi, {
        now: () => Date.parse(older.created_at) + 60_000,
      });
      expect(await store.create(target, { name: "n", base: "dev" })).toBeNull();
      expect(store.getSnapshot().pending[0]).toMatchObject({ error: "unavailable" });
    });

    test("retry sends the project's identity as it is now", async () => {
      const { store, calls } = setup();
      calls.create.mockRejectedValue(new RootsApiError("trust_required"));
      await store.create(target, { name: "n", base: "dev" });
      await store.retry("pending-1", { targetOf: () => ({ ...target, policyRevision: 5 }) });
      expect(calls.create.mock.calls[1]?.[1]).toMatchObject({ policy_revision: 5 });
    });

    test("retry sends the same form again and, on success, clears the row", async () => {
      const made = tree({ branch: "viki/n", name: "n" });
      const { store, calls } = setup();
      calls.create.mockRejectedValueOnce(new RootsApiError("trust_required"));
      await store.create(target, { name: "n", base: "dev" });
      const id = store.getSnapshot().pending[0]?.id ?? "";
      calls.create.mockResolvedValueOnce(made);
      const retried = store.retry(id);
      expect(store.getSnapshot().pending[0]).toMatchObject({ phase: "setting_up", error: null });
      expect(await retried).toEqual(made);
      expect(calls.create).toHaveBeenCalledTimes(2);
      expect(calls.create.mock.calls[1]?.[1]).toEqual({
        policy_revision: 3,
        root_physical_id: "phys-1",
        name: "n",
        base: "dev",
      });
      expect(store.getSnapshot().pending).toEqual([]);
    });

    test("retry of a row that is not failed, or unknown, does nothing", async () => {
      const wait: Deferred<WorktreeJson>[] = [];
      const calls = {
        roots: vi.fn(async () => ({ roots: [], truncated: false })),
        worktrees: vi.fn(async () => ({ worktrees: [], truncated: false })),
        cleanup: vi.fn(async () => []),
        create: vi.fn(deferred(wait)),
      };
      const store = createProjectsStore(calls as unknown as RootsApi, {
        timers: { set: () => 1, clear: () => undefined },
      });
      void store.create(target, { name: "n" });
      expect(await store.retry("pending-1")).toBeNull();
      expect(await store.retry("nope")).toBeNull();
      expect(calls.create).toHaveBeenCalledTimes(1);
    });

    test("dismiss drops a failed row", async () => {
      const { store, calls } = setup();
      calls.create.mockRejectedValueOnce(new RootsApiError("low_disk"));
      await store.create(target, { name: "n" });
      store.dismiss(store.getSnapshot().pending[0]?.id ?? "");
      expect(store.getSnapshot().pending).toEqual([]);
    });

    test("each creation gets its own row and its own id", async () => {
      const wait: Deferred<WorktreeJson>[] = [];
      const calls = {
        roots: vi.fn(async () => ({ roots: [], truncated: false })),
        worktrees: vi.fn(async () => ({ worktrees: [], truncated: false })),
        cleanup: vi.fn(async () => []),
        create: vi.fn(deferred(wait)),
      };
      const store = createProjectsStore(calls as unknown as RootsApi, {
        timers: { set: () => 1, clear: () => undefined },
      });
      void store.create(target, { name: "a" });
      void store.create(target, { name: "b" });
      expect(store.getSnapshot().pending.map((p) => [p.id, p.form.name])).toEqual([
        ["pending-1", "a"],
        ["pending-2", "b"],
      ]);
      wait[0]?.resolve(tree({ branch: "a", name: "a" }));
      await flush();
      expect(store.getSnapshot().pending.map((p) => p.id)).toEqual(["pending-2"]);
    });

    test("a creation finishes after the store is stopped, since it belongs to no view", async () => {
      const made = tree({ branch: "viki/z", name: "z" });
      const wait: Deferred<WorktreeJson>[] = [];
      const calls = {
        roots: vi.fn(async () => ({ roots: [], truncated: false })),
        worktrees: vi.fn(async () => ({ worktrees: [], truncated: false })),
        cleanup: vi.fn(async () => []),
        create: vi.fn(deferred(wait)),
      };
      const store = createProjectsStore(calls as unknown as RootsApi, {
        timers: { set: () => 1, clear: () => undefined },
      });
      store.start([]);
      const done = store.create(target, { name: "z" });
      store.stop();
      wait[0]?.resolve(made);
      expect(await done).toEqual(made);
      expect(store.getSnapshot().pending).toEqual([]);
    });
  });
  describe("git health reads", () => {
    const wt = tree({
      branch: "viki/h",
      name: "h",
      worktree_id: "10000000-0000-4000-8000-0000000000f1",
    });
    const answer = (workspaceId: string, rows: HealthJson["worktrees"] = []): HealthJson => ({
      workspace_id: workspaceId,
      base: { name: "main", oid: OID_B, remote: null },
      main: { branch: "main", changes: 0, truncated: false },
      worktrees: rows,
    });

    function withSync() {
      const sync = {
        health: vi.fn(async (id: string, _wt?: string | null, _signal?: AbortSignal) =>
          answer(id, [healthRow(wt, { changes: 1 })]),
        ),
        fetch: vi.fn(),
        update: vi.fn(),
        abort: vi.fn(),
      };
      const clock = { now: 1_000 };
      const armed = new Map<number, () => void>();
      let next = 1;
      const timers = {
        set: vi.fn((callback: () => void) => {
          armed.set(next, callback);
          return next++;
        }),
        clear: vi.fn(),
      };
      const calls = {
        roots: vi.fn(async () => ({ roots: [] as SessionRootJson[], truncated: false })),
        worktrees: vi.fn(async () => ({ worktrees: [wt], truncated: false })),
        cleanup: vi.fn(async () => []),
        create: vi.fn(),
      };
      const store = createProjectsStore(calls as unknown as RootsApi, {
        timers,
        sync: sync as unknown as SyncApi,
        now: () => clock.now,
      });
      return { store, sync, clock, armed, calls };
    }
    const healthOfP1 = (store: ReturnType<typeof withSync>["store"]) =>
      store.getSnapshot().health?.get(P1);

    test("start reads each project's health once, with no worktree filter", async () => {
      const { store, sync } = withSync();
      store.start([P1, P2]);
      await flush();
      expect(sync.health.mock.calls.map((c) => [c[0], c[1] ?? null]).sort()).toEqual([
        [P1, null],
        [P2, null],
      ]);
      expect(healthOfP1(store)).toMatchObject({
        status: "ok",
        base: { name: "main" },
        main: { changes: 0 },
      });
      expect(healthOfP1(store)?.byWorktree.get(wt.worktree_id)).toMatchObject({ changes: 1 });
    });

    test("without a sync api nothing reads health and the snapshot map stays empty", async () => {
      const { store } = setup();
      store.start([P1]);
      await flush();
      store.nudge([P1]);
      store.gitChanged(P1);
      await flush();
      expect(store.getSnapshot().health).toEqual(new Map());
    });

    test("no timer runs git: the roots poll never reads health", async () => {
      const { store, sync, armed } = withSync();
      store.start([P1]);
      await flush();
      expect(sync.health).toHaveBeenCalledTimes(1);
      for (const fire of [...armed.values()]) fire();
      await flush();
      expect(sync.health).toHaveBeenCalledTimes(1);
    });

    test("refresh reads health again at once, whatever the gap", async () => {
      const { store, sync } = withSync();
      store.start([P1]);
      await flush();
      store.refresh([P1]);
      await flush();
      expect(sync.health).toHaveBeenCalledTimes(2);
    });

    test("gitChanged forces a read inside the gap, also while stopped", async () => {
      const { store, sync } = withSync();
      store.gitChanged(P1);
      await flush();
      expect(sync.health).toHaveBeenCalledTimes(1);
      store.start([P1]);
      await flush();
      store.gitChanged(P1);
      await flush();
      expect(sync.health).toHaveBeenCalledTimes(3);
    });

    test("nudge reads only projects whose last read is older than the gap", async () => {
      const { store, sync, clock } = withSync();
      store.start([P1]);
      await flush();
      clock.now += 9_999;
      store.nudge([P1, P2]);
      await flush();
      expect(sync.health.mock.calls.map((c) => c[0])).toEqual([P1, P2]);
      clock.now += 10_000;
      store.nudge([P1]);
      await flush();
      expect(sync.health.mock.calls.map((c) => c[0])).toEqual([P1, P2, P1]);
    });

    test("a nudge the gap holds back is not remembered: the next one after the gap reads", async () => {
      const { store, sync, clock } = withSync();
      store.start([P1]);
      await flush();
      clock.now += 5_000;
      store.nudge([P1]);
      clock.now += 5_000;
      store.nudge([P1]);
      await flush();
      expect(sync.health).toHaveBeenCalledTimes(2);
    });

    test("the gap is the option's value", async () => {
      const sync = { health: vi.fn(async (id: string) => answer(id)) };
      const clock = { now: 0 };
      const store = createProjectsStore(
        {
          roots: async () => ({ roots: [], truncated: false }),
          worktrees: async () => ({ worktrees: [], truncated: false }),
          cleanup: async () => [],
        } as unknown as RootsApi,
        {
          timers: { set: () => 1, clear: () => undefined },
          sync: sync as unknown as SyncApi,
          minGapMs: 500,
          now: () => clock.now,
        },
      );
      store.start([P1]);
      await flush();
      clock.now = 499;
      store.nudge([P1]);
      clock.now = 500;
      store.nudge([P1]);
      await flush();
      expect(sync.health).toHaveBeenCalledTimes(2);
    });

    test("a nudge while a read is in flight starts no second one", async () => {
      const reads: Deferred<HealthJson>[] = [];
      const { store, sync, clock } = withSync();
      sync.health.mockImplementation(deferred(reads) as never);
      store.start([P1]);
      await flush();
      clock.now += 60_000;
      store.nudge([P1]);
      await flush();
      expect(reads).toHaveLength(1);
    });

    test("the newest read wins and the older one is aborted and ignored", async () => {
      const reads: Deferred<HealthJson>[] = [];
      const { store, sync } = withSync();
      sync.health.mockImplementation(deferred(reads) as never);
      store.start([P1]);
      await flush();
      store.gitChanged(P1);
      await flush();
      expect(reads).toHaveLength(2);
      expect(reads[0]?.signal?.aborted).toBe(true);
      expect(reads[1]?.signal?.aborted).toBe(false);
      reads[1]?.resolve(answer(P1, [healthRow(wt, { changes: 7 })]));
      await flush();
      reads[0]?.resolve(answer(P1, [healthRow(wt, { changes: 1 })]));
      await flush();
      expect(healthOfP1(store)?.byWorktree.get(wt.worktree_id)).toMatchObject({ changes: 7 });
    });

    test("stopped, a nudge reads one project's health and updates its row; stop and refresh stay quiet", async () => {
      const { store, sync, clock } = withSync();
      store.start([P1]);
      await flush();
      store.stop();
      sync.health.mockClear();
      sync.health.mockImplementationOnce(async (id: string) =>
        answer(id, [healthRow(wt, { changes: 9 })]),
      );
      clock.now += 20_000;
      store.nudge([P1]);
      await flush();
      expect(sync.health).toHaveBeenCalledTimes(1);
      expect(healthOfP1(store)?.byWorktree.get(wt.worktree_id)).toMatchObject({ changes: 9 });
      // The minimum gap still holds, and refresh stays a no-op while stopped.
      store.nudge([P1]);
      store.refresh([P1]);
      await flush();
      expect(sync.health).toHaveBeenCalledTimes(1);
    });

    test("an overloaded answer keeps the last good read instead of marking the project failed", async () => {
      const { store, sync } = withSync();
      store.start([P1]);
      await flush();
      sync.health.mockRejectedValueOnce(new SyncApiError("overloaded"));
      store.gitChanged(P1);
      await flush();
      expect(healthOfP1(store)?.status).toBe("ok");
      expect(healthOfP1(store)?.byWorktree.get(wt.worktree_id)).toMatchObject({ changes: 1 });
    });

    test("an overloaded answer before any good read still shows unknown", async () => {
      const { store, sync } = withSync();
      sync.health.mockRejectedValue(new SyncApiError("overloaded"));
      store.start([P1]);
      await flush();
      expect(healthOfP1(store)).toMatchObject({ status: "failed", base: null, main: null });
    });

    test("a failed read marks the project failed and keeps the last good rows; the next success clears it", async () => {
      const { store, sync } = withSync();
      store.start([P1]);
      await flush();
      sync.health.mockRejectedValueOnce(new SyncApiError("unavailable"));
      store.gitChanged(P1);
      await flush();
      expect(healthOfP1(store)?.status).toBe("failed");
      expect(healthOfP1(store)?.byWorktree.get(wt.worktree_id)).toMatchObject({ changes: 1 });
      store.gitChanged(P1);
      await flush();
      expect(healthOfP1(store)?.status).toBe("ok");
    });

    test("a first read that fails still marks the project failed", async () => {
      const { store, sync } = withSync();
      sync.health.mockRejectedValue(new SyncApiError("not_found"));
      store.start([P1]);
      await flush();
      expect(healthOfP1(store)).toMatchObject({ status: "failed", base: null, main: null });
      expect(healthOfP1(store)?.byWorktree.size).toBe(0);
    });

    test("stop aborts a read in flight and drops its answer", async () => {
      const reads: Deferred<HealthJson>[] = [];
      const { store, sync } = withSync();
      sync.health.mockImplementation(deferred(reads) as never);
      store.start([P1]);
      await flush();
      store.stop();
      expect(reads[0]?.signal?.aborted).toBe(true);
      reads[0]?.resolve(answer(P1));
      await flush();
      expect(healthOfP1(store)).toBeUndefined();
    });

    test("stop leaves the read that follows a git action, for the Work tab", async () => {
      const reads: Deferred<HealthJson>[] = [];
      const { store, sync } = withSync();
      sync.health.mockImplementation(deferred(reads) as never);
      store.start([]);
      await flush();
      store.gitChanged(P1);
      store.stop();
      expect(reads[0]?.signal?.aborted).toBe(false);
      reads[0]?.resolve(answer(P1));
      await flush();
      expect(healthOfP1(store)).toMatchObject({ status: "ok" });
    });

    test("gitChanged reads only the project it names", async () => {
      const { store, sync } = withSync();
      store.start([P1, P2]);
      await flush();
      store.gitChanged(P2);
      await flush();
      expect(sync.health.mock.calls.map((c) => c[0])).toEqual([P1, P2, P2]);
    });
  });

  describe("pull request reads", () => {
    const wt = tree({
      branch: "viki/p",
      name: "p",
      worktree_id: "10000000-0000-4000-8000-0000000000e1",
    });
    const answer = (workspaceId: string, rows: PullProjectRowJson[] = []): PullProjectJson => ({
      workspace_id: workspaceId,
      worktrees: rows,
    });

    function withPulls() {
      const pulls = {
        project: vi.fn(async (id: string, _signal?: AbortSignal) =>
          answer(id, [pullRow(wt, { number: 41 })]),
        ),
      };
      const sync = {
        health: vi.fn(async (id: string, _wt?: string | null, _signal?: AbortSignal) => ({
          workspace_id: id,
          base: { name: "main", oid: OID_B, remote: null },
          main: { branch: "main", changes: 0, truncated: false },
          worktrees: [],
        })),
      };
      const clock = { now: 1_000 };
      const armed = new Map<number, () => void>();
      let next = 1;
      const timers = {
        set: vi.fn((callback: () => void) => {
          armed.set(next, callback);
          return next++;
        }),
        clear: vi.fn(),
      };
      const calls = {
        roots: vi.fn(async () => ({ roots: [] as SessionRootJson[], truncated: false })),
        worktrees: vi.fn(async () => ({ worktrees: [wt], truncated: false })),
        cleanup: vi.fn(async () => []),
        create: vi.fn(),
      };
      const store = createProjectsStore(calls as unknown as RootsApi, {
        timers,
        sync: sync as unknown as SyncApi,
        pulls: pulls as unknown as PullsApi,
        now: () => clock.now,
      });
      return { store, pulls, sync, clock, armed };
    }
    type Setup = ReturnType<typeof withPulls>;
    const readOf = (store: Setup["store"], id = P1) => store.getSnapshot().pulls?.get(id);
    const ids = (pulls: Setup["pulls"]) => pulls.project.mock.calls.map((c) => c[0]);

    test("start reads each project's pull requests once, one project at a time", async () => {
      const { store, pulls } = withPulls();
      const reads: Deferred<PullProjectJson>[] = [];
      pulls.project.mockImplementation(deferred(reads) as never);
      store.start([P1, P2]);
      await flush();
      expect(ids(pulls)).toEqual([P1]);
      reads[0]?.resolve(answer(P1, [pullRow(wt, { number: 7 })]));
      await flush();
      expect(ids(pulls)).toEqual([P1, P2]);
      expect(readOf(store)).toMatchObject({ status: "ok", refusal: null });
      expect(readOf(store)?.byWorktree.get(wt.worktree_id)).toMatchObject({ pull: { number: 7 } });
      reads[1]?.resolve(answer(P2));
      await flush();
      expect(readOf(store, P2)?.byWorktree.size).toBe(0);
    });

    test("refresh reads again, and does nothing while stopped", async () => {
      const { store, pulls } = withPulls();
      store.refresh([P1]);
      await flush();
      expect(pulls.project).not.toHaveBeenCalled();
      store.start([P1]);
      await flush();
      store.refresh([P1, P2]);
      await flush();
      expect(ids(pulls)).toEqual([P1, P1, P2]);
    });

    test("prChanged reads the one project it names at once, also while stopped", async () => {
      const { store, pulls } = withPulls();
      store.prChanged(P2);
      await flush();
      expect(ids(pulls)).toEqual([P2]);
      expect(readOf(store, P2)?.status).toBe("ok");
      store.start([P1]);
      await flush();
      store.prChanged(P1);
      await flush();
      expect(ids(pulls)).toEqual([P2, P1, P1]);
    });

    test("focus, a turn's end, the roots poll and every timer read no pull request", async () => {
      const { store, pulls, sync, clock, armed } = withPulls();
      store.start([P1, P2]);
      await flush();
      expect(pulls.project).toHaveBeenCalledTimes(2);
      pulls.project.mockClear();
      sync.health.mockClear();
      clock.now += 60_000;
      store.nudge([P1, P2]);
      store.nudge([P1]);
      store.gitChanged(P1);
      for (const fire of [...armed.values()]) fire();
      clock.now += 60_000;
      store.nudge([P1, P2]);
      await flush();
      expect(sync.health.mock.calls.length).toBeGreaterThan(0);
      expect(pulls.project).not.toHaveBeenCalled();
    });

    test("a nudge while stopped reads health but no pull request", async () => {
      const { store, pulls, sync } = withPulls();
      store.nudge([P1]);
      await flush();
      expect(sync.health).toHaveBeenCalledTimes(1);
      expect(pulls.project).not.toHaveBeenCalled();
    });

    test("single flight: one read runs at a time, and a project already waiting is read once", async () => {
      const { store, pulls } = withPulls();
      let running = 0;
      let most = 0;
      pulls.project.mockImplementation(async (id: string) => {
        running += 1;
        most = Math.max(most, running);
        await Promise.resolve();
        running -= 1;
        return answer(id);
      });
      store.start([P1, P2]);
      store.prChanged(P2);
      store.prChanged(P2);
      await flush();
      expect(most).toBe(1);
      expect(ids(pulls)).toEqual([P1, P2]);
    });

    test("a request during a running read lets it finish, then reads once more; the newest wins", async () => {
      const { store, pulls } = withPulls();
      const reads: Deferred<PullProjectJson>[] = [];
      pulls.project.mockImplementation(deferred(reads) as never);
      store.start([P1]);
      await flush();
      store.prChanged(P1);
      store.prChanged(P1);
      store.refresh([P1]);
      await flush();
      expect(reads).toHaveLength(1);
      expect(reads[0]?.signal?.aborted).toBe(false);
      reads[0]?.resolve(answer(P1, [pullRow(wt, { number: 1 })]));
      await flush();
      expect(reads).toHaveLength(2);
      expect(readOf(store)?.byWorktree.get(wt.worktree_id)).toMatchObject({ pull: { number: 1 } });
      reads[1]?.resolve(answer(P1, [pullRow(wt, { number: 9 })]));
      await flush();
      expect(reads).toHaveLength(2);
      expect(readOf(store)?.byWorktree.get(wt.worktree_id)).toMatchObject({ pull: { number: 9 } });
    });

    test("stop aborts a running read even when another read was asked for", async () => {
      const { store, pulls } = withPulls();
      const reads: Deferred<PullProjectJson>[] = [];
      pulls.project.mockImplementation(deferred(reads) as never);
      store.start([P1]);
      await flush();
      store.prChanged(P1);
      store.stop();
      expect(reads[0]?.signal?.aborted).toBe(true);
      reads[0]?.resolve(answer(P1));
      await flush();
      expect(reads).toHaveLength(1);
      expect(readOf(store)).toBeUndefined();
    });

    test("a failed read keeps the last good one; the next success clears the mark", async () => {
      const { store, pulls } = withPulls();
      store.start([P1]);
      await flush();
      pulls.project.mockRejectedValueOnce(new PullsApiError("overloaded"));
      store.prChanged(P1);
      await flush();
      expect(readOf(store)?.status).toBe("failed");
      expect(readOf(store)?.byWorktree.get(wt.worktree_id)).toMatchObject({ pull: { number: 41 } });
      store.prChanged(P1);
      await flush();
      expect(readOf(store)?.status).toBe("ok");
    });

    test("readAt is the store clock at an ok answer or a refusal; a failed read keeps the known one", async () => {
      const { store, pulls, clock } = withPulls();
      store.start([P1]);
      await flush();
      expect(readOf(store)?.readAt).toBe(1_000);
      clock.now = 5_000;
      pulls.project.mockRejectedValueOnce(new PullsApiError("overloaded"));
      store.prChanged(P1);
      await flush();
      expect(readOf(store)).toMatchObject({ status: "failed", readAt: 1_000 });
      clock.now = 9_000;
      pulls.project.mockRejectedValueOnce(new PullsApiError("gh_signed_out"));
      store.prChanged(P1);
      await flush();
      expect(readOf(store)).toMatchObject({
        status: "ok",
        refusal: "gh_signed_out",
        readAt: 9_000,
      });
      clock.now = 12_000;
      store.prChanged(P1);
      await flush();
      expect(readOf(store)).toMatchObject({ status: "ok", refusal: null, readAt: 12_000 });
    });

    test("a project never answered has no readAt", async () => {
      const { store, pulls } = withPulls();
      pulls.project.mockRejectedValue(new PullsApiError("overloaded"));
      store.start([P1]);
      await flush();
      expect(readOf(store)?.status).toBe("failed");
      expect(readOf(store)?.readAt).toBeUndefined();
    });

    test("an older server's not_found leaves the rows unread", async () => {
      const { store, pulls } = withPulls();
      pulls.project.mockRejectedValue(new PullsApiError("not_found"));
      store.start([P1]);
      await flush();
      expect(readOf(store)).toMatchObject({ status: "failed", refusal: null });
      expect(readOf(store)?.byWorktree.size).toBe(0);
      const [group] = rowsFor({ worktrees: [wt], pulls: store.getSnapshot().pulls ?? new Map() });
      expect(group?.rows[0]?.facts.pr).toEqual({ read: "unread" });
    });

    test("gh missing, signed out and not on GitHub are kept as the project's answer", async () => {
      const { store, pulls } = withPulls();
      store.start([P1]);
      await flush();
      for (const code of ["gh_missing", "gh_signed_out", "not_github"]) {
        pulls.project.mockRejectedValueOnce(new PullsApiError(code));
        store.prChanged(P1);
        await flush();
        expect(readOf(store), code).toMatchObject({ status: "ok", refusal: code });
        expect(readOf(store)?.byWorktree.size, code).toBe(0);
      }
      store.prChanged(P1);
      await flush();
      expect(readOf(store)).toMatchObject({ status: "ok", refusal: null });
      expect(readOf(store)?.byWorktree.size).toBe(1);
    });

    test("stop aborts the read in flight, drops its answer and the reads waiting", async () => {
      const { store, pulls } = withPulls();
      const reads: Deferred<PullProjectJson>[] = [];
      pulls.project.mockImplementation(deferred(reads) as never);
      store.start([P1, P2]);
      await flush();
      store.stop();
      expect(reads[0]?.signal?.aborted).toBe(true);
      reads[0]?.resolve(answer(P1));
      await flush();
      expect(readOf(store)).toBeUndefined();
      expect(ids(pulls)).toEqual([P1]);
    });

    test("without a pulls api nothing reads and the snapshot map stays empty", async () => {
      const { store } = setup();
      store.start([P1]);
      store.prChanged(P1);
      store.refresh([P1]);
      await flush();
      expect(store.getSnapshot().pulls).toEqual(new Map());
    });
  });

  describe("storage reads", () => {
    const stored = (bytes: number | null): StorageJson => ({
      measured_at: null,
      measuring: false,
      work_home: {
        bytes,
        complete: true,
        free_bytes: null,
        floor_bytes: 0,
        budget_bytes: null,
        over_budget: false,
      },
      session_temp: { bytes: null, folders: 0 },
      worktrees: [],
    });

    function withStorage() {
      const storage = {
        read: vi.fn(async (_signal?: AbortSignal) => stored(100)),
      };
      const sync = {
        health: vi.fn(async (id: string, _wt?: string | null, _signal?: AbortSignal) => ({
          workspace_id: id,
          base: { name: "main", oid: OID_B, remote: null },
          main: { branch: "main", changes: 0, truncated: false },
          worktrees: [],
        })),
      };
      const clock = { now: 1_000 };
      const armed = new Map<number, () => void>();
      let next = 1;
      const timers = {
        set: vi.fn((callback: () => void) => {
          armed.set(next, callback);
          return next++;
        }),
        clear: vi.fn(),
      };
      const calls = {
        roots: vi.fn(async () => ({ roots: [] as SessionRootJson[], truncated: false })),
        worktrees: vi.fn(async () => ({ worktrees: [], truncated: false })),
        cleanup: vi.fn(async () => []),
        create: vi.fn(),
      };
      const store = createProjectsStore(calls as unknown as RootsApi, {
        timers,
        sync: sync as unknown as SyncApi,
        storage,
        now: () => clock.now,
      });
      return { store, storage, sync, clock, armed };
    }
    const readOf = (store: ReturnType<typeof withStorage>["store"]) => store.getSnapshot().storage;

    test("start and refresh read storage once each; refresh does nothing while stopped", async () => {
      const { store, storage } = withStorage();
      store.refresh([P1]);
      await flush();
      expect(storage.read).not.toHaveBeenCalled();
      store.start([P1]);
      await flush();
      expect(storage.read).toHaveBeenCalledTimes(1);
      expect(readOf(store)).toEqual({ status: "ok", data: stored(100) });
      store.refresh([P1]);
      await flush();
      expect(storage.read).toHaveBeenCalledTimes(2);
    });

    test("storageChanged reads again, also while stopped", async () => {
      const { store, storage } = withStorage();
      store.storageChanged();
      await flush();
      expect(storage.read).toHaveBeenCalledTimes(1);
      expect(readOf(store)?.status).toBe("ok");
    });

    test("the poll, focus, a turn's end and every timer read no storage", async () => {
      const { store, storage, sync, clock, armed } = withStorage();
      store.start([P1, P2]);
      await flush();
      expect(storage.read).toHaveBeenCalledTimes(1);
      storage.read.mockClear();
      sync.health.mockClear();
      clock.now += 60_000;
      store.nudge([P1, P2]);
      store.nudge([P1]);
      store.gitChanged(P1);
      store.prChanged(P1);
      for (const fire of [...armed.values()]) fire();
      clock.now += 60_000;
      store.nudge([P1, P2]);
      await flush();
      expect(sync.health.mock.calls.length).toBeGreaterThan(0);
      expect(storage.read).not.toHaveBeenCalled();
    });

    test("a nudge while stopped reads no storage", async () => {
      const { store, storage } = withStorage();
      store.nudge([P1]);
      await flush();
      expect(storage.read).not.toHaveBeenCalled();
    });

    test("single flight: requests during a read queue one more, and the newest wins", async () => {
      const { store, storage } = withStorage();
      const reads: Deferred<StorageJson>[] = [];
      storage.read.mockImplementation(deferred(reads) as never);
      store.start([P1]);
      await flush();
      store.storageChanged();
      store.storageChanged();
      store.refresh([P1]);
      await flush();
      expect(reads).toHaveLength(1);
      expect(reads[0]?.signal?.aborted).toBe(false);
      reads[0]?.resolve(stored(1));
      await flush();
      expect(reads).toHaveLength(2);
      expect(readOf(store)?.data?.work_home.bytes).toBe(1);
      reads[1]?.resolve(stored(9));
      await flush();
      expect(reads).toHaveLength(2);
      expect(readOf(store)?.data?.work_home.bytes).toBe(9);
    });

    test("stop aborts the read in flight, drops its answer and the queued read", async () => {
      const { store, storage } = withStorage();
      const reads: Deferred<StorageJson>[] = [];
      storage.read.mockImplementation(deferred(reads) as never);
      store.start([P1]);
      await flush();
      store.storageChanged();
      store.stop();
      expect(reads[0]?.signal?.aborted).toBe(true);
      reads[0]?.resolve(stored(5));
      await flush();
      expect(reads).toHaveLength(1);
      expect(readOf(store)).toEqual({ status: "unread", data: null });
    });

    test("a failed read keeps the last good one; the next success clears the mark", async () => {
      const { store, storage } = withStorage();
      store.start([P1]);
      await flush();
      storage.read.mockRejectedValueOnce(new StorageApiError("unavailable"));
      store.storageChanged();
      await flush();
      expect(readOf(store)).toEqual({ status: "failed", data: stored(100) });
      store.storageChanged();
      await flush();
      expect(readOf(store)?.status).toBe("ok");
    });

    test("a first read that fails is failed with no data", async () => {
      const { store, storage } = withStorage();
      storage.read.mockRejectedValue(new Error("boom"));
      store.start([P1]);
      await flush();
      expect(readOf(store)).toEqual({ status: "failed", data: null });
    });

    test("an older server's not_found leaves storage unread", async () => {
      const { store, storage } = withStorage();
      storage.read.mockRejectedValue(new StorageApiError("not_found"));
      store.start([P1]);
      await flush();
      expect(readOf(store)).toEqual({ status: "unread", data: null });
    });

    test("without a storage api nothing reads and storage stays unread", async () => {
      const { store } = setup();
      store.start([P1]);
      store.storageChanged();
      store.refresh([P1]);
      await flush();
      expect(readOf(store as never)).toEqual({ status: "unread", data: null });
    });
  });

  describe("New worktree fetches the base first", () => {
    const target = { workspaceId: P1, policyRevision: 3, rootPhysicalId: "phys-1" };
    const FETCHED = "c".repeat(40);

    function withSync() {
      const sync = {
        health: vi.fn(),
        fetch: vi.fn(
          async (): Promise<FetchJson> => ({
            outcome: "fetched",
            base: "origin/main",
            oid: FETCHED,
          }),
        ),
        update: vi.fn(),
        abort: vi.fn(),
      };
      const calls = {
        roots: vi.fn(async () => ({ roots: [] as SessionRootJson[], truncated: false })),
        worktrees: vi.fn(async () => ({ worktrees: [] as WorktreeJson[], truncated: false })),
        cleanup: vi.fn(async () => []),
        create: vi.fn(async (_id: string, _body: unknown) =>
          tree({ branch: "viki/made", name: "made" }),
        ),
      };
      const store = createProjectsStore(calls as unknown as RootsApi, {
        timers: { set: () => 1, clear: () => undefined },
        sync: sync as unknown as SyncApi,
      });
      return { store, sync, calls };
    }
    const createBody = (calls: ReturnType<typeof withSync>["calls"], at = 0) =>
      calls.create.mock.calls[at]?.[1];

    test("fetch runs first and the create starts from the fetched oid", async () => {
      const { store, sync, calls } = withSync();
      const done = store.create(target, { name: "fix" });
      expect(store.getSnapshot().pending[0]).toMatchObject({ phase: "setting_up", step: "fetch" });
      expect(sync.fetch).toHaveBeenCalledWith(P1, {
        policy_revision: 3,
        root_physical_id: "phys-1",
      });
      await done;
      expect(createBody(calls)).toEqual({
        policy_revision: 3,
        root_physical_id: "phys-1",
        name: "fix",
        base: FETCHED,
      });
      expect(store.getSnapshot().pending).toEqual([]);
    });

    test("the step moves to create while the create is in flight", async () => {
      const { store, calls } = withSync();
      let release: (made: WorktreeJson) => void = () => {};
      calls.create.mockImplementationOnce(
        () => new Promise((resolve) => (release = resolve as typeof release)),
      );
      const done = store.create(target, { name: "fix" });
      await flush();
      expect(store.getSnapshot().pending[0]).toMatchObject({ phase: "setting_up", step: "create" });
      release(tree({ branch: "viki/fix", name: "fix" }));
      await done;
    });

    test("a fetched base stays on the row while the create runs, so its steps show", async () => {
      const { store, sync, calls } = withSync();
      sync.fetch.mockResolvedValueOnce({ outcome: "fetched", base: "origin/main", oid: FETCHED });
      let release: (made: WorktreeJson) => void = () => {};
      calls.create.mockImplementationOnce(
        () => new Promise((resolve) => (release = resolve as typeof release)),
      );
      const done = store.create(target, { name: "fix" });
      await flush();
      expect(store.getSnapshot().pending[0]).toMatchObject({
        step: "create",
        fetch: { base: "origin/main", oid: FETCHED },
      });
      release(tree({ branch: "viki/fix", name: "fix" }));
      await done;
    });

    test("a local base creates from the current checkout, as before", async () => {
      const { store, sync, calls } = withSync();
      sync.fetch.mockResolvedValueOnce({ outcome: "local", base: "main", oid: FETCHED });
      await store.create(target, { name: "fix" });
      expect(createBody(calls)).toEqual({
        policy_revision: 3,
        root_physical_id: "phys-1",
        name: "fix",
      });
    });

    test("offline fails the row with the base name and the last oid, and makes nothing", async () => {
      const { store, sync, calls } = withSync();
      sync.fetch.mockResolvedValueOnce({
        outcome: "offline" as const,
        base: "origin/main",
        oid: FETCHED,
      });
      expect(await store.create(target, { name: "fix" })).toBeNull();
      expect(calls.create).not.toHaveBeenCalled();
      expect(store.getSnapshot().pending[0]).toMatchObject({
        phase: "failed",
        step: "fetch",
        error: "fetch_offline",
        fetch: { base: "origin/main", oid: FETCHED },
      });
    });

    test("offline with no fetched copy yet keeps a null oid", async () => {
      const { store, sync } = withSync();
      sync.fetch.mockResolvedValueOnce({
        outcome: "offline" as const,
        base: "origin/main",
        oid: null,
      });
      await store.create(target, { name: "fix" });
      expect(store.getSnapshot().pending[0]?.fetch).toEqual({ base: "origin/main", oid: null });
    });

    test("Retry fetches again and creates from the new oid", async () => {
      const { store, sync, calls } = withSync();
      sync.fetch.mockResolvedValueOnce({
        outcome: "offline" as const,
        base: "origin/main",
        oid: "d".repeat(40),
      });
      await store.create(target, { name: "fix" });
      const id = store.getSnapshot().pending[0]?.id ?? "";
      const again = store.retry(id);
      expect(store.getSnapshot().pending[0]).toMatchObject({
        phase: "setting_up",
        step: "fetch",
        error: null,
      });
      expect(store.getSnapshot().pending[0]?.fetch).toBeUndefined();
      await again;
      expect(sync.fetch).toHaveBeenCalledTimes(2);
      expect(createBody(calls)).toMatchObject({ base: FETCHED });
      expect(store.getSnapshot().pending).toEqual([]);
    });

    test("Use last fetched creates from the last oid and fetches nothing", async () => {
      const { store, sync, calls } = withSync();
      const last = "d".repeat(40);
      sync.fetch.mockResolvedValueOnce({
        outcome: "offline" as const,
        base: "origin/main",
        oid: last,
      });
      await store.create(target, { name: "fix" });
      const id = store.getSnapshot().pending[0]?.id ?? "";
      const made = await store.retry(id, { useLast: true });
      expect(made).not.toBeNull();
      expect(sync.fetch).toHaveBeenCalledTimes(1);
      expect(createBody(calls)).toMatchObject({ name: "fix", base: last });
    });

    test("Use last with no last oid fetches again like a plain Retry", async () => {
      const { store, sync } = withSync();
      sync.fetch.mockResolvedValueOnce({
        outcome: "offline" as const,
        base: "origin/main",
        oid: null,
      });
      await store.create(target, { name: "fix" });
      await store.retry(store.getSnapshot().pending[0]?.id ?? "", { useLast: true });
      expect(sync.fetch).toHaveBeenCalledTimes(2);
    });

    test("a create that fails after Use last can Retry and fetch", async () => {
      const { store, sync, calls } = withSync();
      sync.fetch.mockResolvedValueOnce({
        outcome: "offline" as const,
        base: "origin/main",
        oid: "d".repeat(40),
      });
      await store.create(target, { name: "fix" });
      calls.create.mockRejectedValueOnce(new RootsApiError("name_taken"));
      await store.retry(store.getSnapshot().pending[0]?.id ?? "", { useLast: true });
      expect(store.getSnapshot().pending[0]).toMatchObject({
        phase: "failed",
        step: "create",
        error: "name_taken",
      });
    });

    test("a refused fetch fails the row at the fetch step with the server's code", async () => {
      const { store, sync, calls } = withSync();
      sync.fetch.mockRejectedValueOnce(new SyncApiError("trust_required"));
      await store.create(target, { name: "fix" });
      expect(calls.create).not.toHaveBeenCalled();
      expect(store.getSnapshot().pending[0]).toMatchObject({
        phase: "failed",
        step: "fetch",
        error: "trust_required",
      });
    });

    test("a fetch that is not a typed refusal reads as unavailable", async () => {
      const { store, sync } = withSync();
      sync.fetch.mockRejectedValueOnce(new Error("network"));
      await store.create(target, { name: "fix" });
      expect(store.getSnapshot().pending[0]).toMatchObject({ step: "fetch", error: "unavailable" });
    });

    test("an older server's 404 skips the step and creates as before", async () => {
      const { store, sync, calls } = withSync();
      sync.fetch.mockRejectedValueOnce(new SyncApiError("not_found"));
      await store.create(target, { name: "fix" });
      expect(createBody(calls)).toEqual({
        policy_revision: 3,
        root_physical_id: "phys-1",
        name: "fix",
      });
      expect(store.getSnapshot().pending).toEqual([]);
    });

    test.each([["detached_target"], ["unsupported_branch"], ["remote_unsupported"], ["no_remote"]])(
      "a fetch refused with %s creates from the current checkout, with no fetch step",
      async (code) => {
        const { store, sync, calls } = withSync();
        sync.fetch.mockRejectedValueOnce(new SyncApiError(code));
        let release: (made: WorktreeJson) => void = () => {};
        calls.create.mockImplementationOnce(
          () => new Promise((resolve) => (release = resolve as typeof release)),
        );
        const done = store.create(target, { name: "fix" });
        await flush();
        const row = store.getSnapshot().pending[0];
        expect(row).toMatchObject({ phase: "setting_up", step: "create", error: null });
        expect(row?.fetch).toBeUndefined();
        release(tree({ branch: "viki/fix", name: "fix" }));
        await done;
        expect(createBody(calls)).toEqual({
          policy_revision: 3,
          root_physical_id: "phys-1",
          name: "fix",
        });
        expect(store.getSnapshot().pending).toEqual([]);
      },
    );

    test("a typed branch or a typed starting branch does not fetch", async () => {
      const { store, sync, calls } = withSync();
      await store.create(target, { name: "a", branch: "viki/a" });
      await store.create(target, { name: "b", base: "dev" });
      expect(sync.fetch).not.toHaveBeenCalled();
      expect(createBody(calls, 1)).toMatchObject({ base: "dev" });
      expect(store.getSnapshot().pending).toEqual([]);
    });

    test("a typed form's row is at the create step from the start", () => {
      const { store } = withSync();
      void store.create(target, { name: "a", base: "dev" });
      expect(store.getSnapshot().pending[0]?.step).toBe("create");
    });

    test("Also in does not fetch", async () => {
      const { store, sync } = withSync();
      const start = vi.fn(async () => new RootsApiError("low_disk"));
      await store.createAcross([target], { name: "fix" }, start);
      expect(sync.fetch).not.toHaveBeenCalled();
      expect(store.getSnapshot().pending[0]).toMatchObject({ step: "create" });
    });
  });

  describe("createAcross (Also in)", () => {
    const SESSION = "20000000-0000-4000-8000-000000000001";
    const targets = [
      { workspaceId: P1, policyRevision: 3, rootPhysicalId: "phys-1" },
      { workspaceId: P2, policyRevision: 4, rootPhysicalId: "phys-2" },
    ];
    const taskRoot = (): SessionRootJson =>
      root(SESSION, P1, "10000000-0000-4000-8000-0000000000e1", {
        additional_workspace_ids: [P2],
        additional_worktree_ids: ["10000000-0000-4000-8000-0000000000e2"],
      });
    const madeTrees = () => [
      tree({
        worktree_id: "10000000-0000-4000-8000-0000000000e1",
        workspace_id: P1,
        branch: "viki/fix",
        name: "fix",
      }),
      tree({
        worktree_id: "10000000-0000-4000-8000-0000000000e2",
        workspace_id: P2,
        branch: "viki/fix",
        name: "fix",
      }),
    ];

    function across() {
      const calls = {
        roots: vi.fn(async () => ({ roots: [] as SessionRootJson[], truncated: false })),
        worktrees: vi.fn(async () => ({ worktrees: [] as WorktreeJson[], truncated: false })),
        cleanup: vi.fn(async () => []),
        create: vi.fn(),
        startTask: vi.fn(async (_body: unknown) => ({ root: taskRoot(), worktrees: madeTrees() })),
      };
      const store = createProjectsStore(calls as unknown as RootsApi, {
        timers: { set: () => 1, clear: () => undefined },
      });
      /** What the app's `startRecordedSession(record, true, draft)` does with the record step. */
      const start = vi.fn(async (record: (id: string) => Promise<void>) => {
        try {
          await record(SESSION);
          return null;
        } catch (error) {
          return error instanceof RootsApiError ? error : new RootsApiError("unavailable");
        }
      });
      return { store, calls, start };
    }
    const rowsNow = (store: ReturnType<typeof across>["store"]) =>
      store.getSnapshot().pending.map((p) => [p.workspaceId, p.phase, p.error]);

    beforeEach(() => resetRoots());
    afterEach(() => resetRoots());

    test("shows one setting-up row per project at once and sends the one task body", async () => {
      const { store, calls, start } = across();
      const done = store.createAcross(
        targets,
        { name: "fix", purpose: "Fix it", base: "dev", firstMessage: "Go." },
        start,
      );
      expect(store.getSnapshot().pending.map((p) => [p.id, p.workspaceId, p.phase])).toEqual([
        ["pending-1", P1, "setting_up"],
        ["pending-2", P2, "setting_up"],
      ]);
      await done;
      expect(calls.startTask).toHaveBeenCalledTimes(1);
      expect(calls.startTask).toHaveBeenCalledWith({
        session_id: SESSION,
        name: "fix",
        purpose: "Fix it",
        folders: [
          { workspace_id: P1, policy_revision: 3, root_physical_id: "phys-1" },
          { workspace_id: P2, policy_revision: 4, root_physical_id: "phys-2" },
        ],
      });
      expect(calls.create).not.toHaveBeenCalled();
    });

    test("leaves purpose out when empty and never sends a branch, a base or the first message", async () => {
      const { store, calls, start } = across();
      await store.createAcross(targets, { name: "fix", firstMessage: "Go.", branch: "x" }, start);
      expect(calls.startTask.mock.calls[0]?.[0]).toEqual({
        session_id: SESSION,
        name: "fix",
        folders: expect.any(Array),
      });
    });

    test("on success every row resolves together, the root and trees are noted, the trees returned", async () => {
      const { store, start } = across();
      const result = await store.createAcross(targets, { name: "fix" }, start);
      expect(result).toEqual(madeTrees());
      expect(store.getSnapshot().pending).toEqual([]);
      const { result: held } = readRoots();
      expect(held.worktrees.map((w) => w.worktree_id).sort()).toEqual(
        madeTrees()
          .map((w) => w.worktree_id)
          .sort(),
      );
      expect(held.roots.get(SESSION)?.additional_workspace_ids).toEqual([P2]);
    });

    test("no row resolves before the one answer comes", async () => {
      const { store, calls, start } = across();
      let release: (value: { root: SessionRootJson; worktrees: WorktreeJson[] }) => void = () => {};
      calls.startTask.mockImplementationOnce(
        () => new Promise((resolve) => (release = resolve as typeof release)),
      );
      const done = store.createAcross(targets, { name: "fix" }, start);
      await flush();
      expect(store.getSnapshot().pending).toHaveLength(2);
      release({ root: taskRoot(), worktrees: madeTrees() });
      await done;
      expect(store.getSnapshot().pending).toEqual([]);
    });

    test("a refusal naming a project fails that row with the code and drops the others", async () => {
      const { store, calls, start } = across();
      calls.startTask.mockRejectedValueOnce(new RootsApiError("name_taken", P2));
      expect(await store.createAcross(targets, { name: "fix" }, start)).toBeNull();
      expect(rowsNow(store)).toEqual([[P2, "failed", "name_taken"]]);
      expect(store.getSnapshot().pending[0]?.form).toEqual({ name: "fix" });
    });

    test("a refusal naming no project fails every row with the code", async () => {
      const { store, calls, start } = across();
      calls.startTask.mockRejectedValueOnce(new RootsApiError("worktree_limit"));
      await store.createAcross(targets, { name: "fix" }, start);
      expect(rowsNow(store)).toEqual([
        [P1, "failed", "worktree_limit"],
        [P2, "failed", "worktree_limit"],
      ]);
    });

    test("a refusal naming a project that is not a target fails every row", async () => {
      const { store, calls, start } = across();
      calls.startTask.mockRejectedValueOnce(
        new RootsApiError("low_disk", "00000000-0000-4000-8000-0000000000ff"),
      );
      await store.createAcross(targets, { name: "fix" }, start);
      expect(rowsNow(store)).toEqual([
        [P1, "failed", "low_disk"],
        [P2, "failed", "low_disk"],
      ]);
    });

    test("a start that refuses before recording fails every row with its code", async () => {
      const { store, calls } = across();
      const start = vi.fn(async () => new RootsApiError("too_many_sessions"));
      expect(await store.createAcross(targets, { name: "fix" }, start)).toBeNull();
      expect(calls.startTask).not.toHaveBeenCalled();
      expect(rowsNow(store)).toEqual([
        [P1, "failed", "too_many_sessions"],
        [P2, "failed", "too_many_sessions"],
      ]);
    });

    test("an api without startTask reads as unavailable", async () => {
      const { store, calls, start } = across();
      (calls as { startTask?: unknown }).startTask = undefined;
      await store.createAcross(targets, { name: "fix" }, start);
      expect(rowsNow(store)).toEqual([
        [P1, "failed", "unavailable"],
        [P2, "failed", "unavailable"],
      ]);
    });

    test("a start that throws reads as unavailable", async () => {
      const { store } = across();
      const start = vi.fn(async () => {
        throw new Error("boom");
      });
      await store.createAcross(targets, { name: "fix" }, start);
      expect(rowsNow(store)).toEqual([
        [P1, "failed", "unavailable"],
        [P2, "failed", "unavailable"],
      ]);
    });

    test.each([
      ["the root is recorded: the rows end as made", true],
      ["nothing was recorded: the rows fail", false],
    ])("a lost answer reads the lists again, %s", async (_name, recorded) => {
      const { store, calls, start } = across();
      calls.startTask.mockRejectedValueOnce(new RootsApiError("unavailable"));
      Object.assign(calls, {
        roots: vi.fn(async () => ({ roots: recorded ? [taskRoot()] : [], truncated: false })),
        worktrees: vi.fn(async () => ({
          worktrees: recorded ? madeTrees() : [],
          truncated: false,
        })),
      });
      const unopened = vi.fn();
      const made = await store.createAcross(targets, { name: "fix" }, start, unopened);
      expect(made).toEqual(recorded ? madeTrees() : null);
      expect(unopened).toHaveBeenCalledTimes(recorded ? 1 : 0);
      expect(rowsNow(store)).toEqual(
        recorded
          ? []
          : [
              [P1, "failed", "unavailable"],
              [P2, "failed", "unavailable"],
            ],
      );
      expect(calls.startTask).toHaveBeenCalledTimes(1);
    });

    test("a lost answer waits between two trees, until the root is recorded", async () => {
      const { store, calls, start } = across();
      calls.startTask.mockRejectedValueOnce(new RootsApiError("unavailable"));
      const [first, second] = madeTrees().map((one) => ({
        ...one,
        created_at: new Date().toISOString(),
      })) as [WorktreeJson, WorktreeJson];
      const listed = [[first], [first, { ...second, state: "creating" as const }], [first, second]];
      calls.worktrees.mockImplementation(async () => ({
        worktrees: listed[0] ?? [],
        truncated: false,
      }));
      store.start([]);
      const made = store.createAcross(targets, { name: "fix" }, start);
      for (let read = 0; read < 3; read += 1) {
        store.refresh([]);
        await new Promise((resolve) => setTimeout(resolve));
        expect(rowsNow(store)).toEqual([
          [P1, "setting_up", null],
          [P2, "setting_up", null],
        ]);
        if (read < 2) listed.shift();
      }
      calls.roots.mockResolvedValue({ roots: [taskRoot()], truncated: false });
      store.refresh([]);
      expect(await made).toEqual([first, second]);
      expect(rowsNow(store)).toEqual([]);
    });

    test("Retry on a failed Also in row sends the whole task again, all rows setting up", async () => {
      const { store, calls, start } = across();
      calls.startTask.mockRejectedValueOnce(new RootsApiError("low_disk", P2));
      await store.createAcross(targets, { name: "fix", purpose: "p" }, start);
      const id = store.getSnapshot().pending[0]?.id ?? "";
      const again = store.retry(id);
      expect(rowsNow(store)).toEqual([
        [P1, "setting_up", null],
        [P2, "setting_up", null],
      ]);
      expect(await again).toBeNull();
      expect(calls.startTask).toHaveBeenCalledTimes(2);
      expect(calls.startTask.mock.calls[1]?.[0]).toEqual(calls.startTask.mock.calls[0]?.[0]);
      expect(store.getSnapshot().pending).toEqual([]);
      expect(calls.create).not.toHaveBeenCalled();
    });

    test("dismiss drops a failed Also in row", async () => {
      const { store, calls, start } = across();
      calls.startTask.mockRejectedValueOnce(new RootsApiError("name_taken", P1));
      await store.createAcross(targets, { name: "fix" }, start);
      store.dismiss(store.getSnapshot().pending[0]?.id ?? "");
      expect(store.getSnapshot().pending).toEqual([]);
    });
  });
});

function readRoots() {
  const { result, unmount } = renderHook(() => useRoots());
  const snapshot = result.current;
  unmount();
  return { result: snapshot };
}
