/**
 * Projects fakes for the scene builders (a port of the render harness's `_tree.tsx` and `_work.tsx`,
 * only what the Projects scene calls: the roots, review, sync and pull request clients). One code
 * project, "app", with one worktree, "fix-login", whose branch is ahead of its base and has an open
 * pull request. Browser-servable: nothing here imports `vitest` or Node. A call the scene does not
 * make stays pending; it is never answered with data the scene did not choose.
 */
import type { AppProps } from "../../../src/App";
import type { PullJson, PullsApi } from "../../../src/clients/code/pullsApi";
import type { ReviewApi, ReviewJson } from "../../../src/clients/code/reviewApi";
import {
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../../src/clients/code/rootsApi";
import type { HealthJson, HealthWorktreeJson, SyncApi } from "../../../src/clients/code/syncApi";
import { workspaceFixture } from "../../../src/testShell";
import type { vaultShell } from "./bots";

const CODE = "55555555-5555-4555-8555-555555555555";
const WORKTREE = "77777777-7777-4777-8777-777777777777";
const AT = "2026-12-02T00:00:00Z";
const BASE_OID = "a".repeat(40);
const HEAD_OID = "b".repeat(40);
const BRANCH = "feat/search-box";
const pending = <T>() => new Promise<T>(() => {});

const worktree: WorktreeJson = {
  worktree_id: WORKTREE,
  workspace_id: CODE,
  branch: BRANCH,
  base_oid: BASE_OID,
  path: "C:/work/app-search-box",
  state: "ready",
  created_at: AT,
  updated_at: AT,
  origin: "ui",
  name: "search-box",
  purpose: "Add a search box to the header",
  pinned: false,
  card: null,
};

/** The roots client: no chat is recorded against the worktree, so its page lists no chats. */
function rootsApi(): RootsApi {
  return {
    roots: async () => ({ roots: [], truncated: false }),
    worktrees: async () => ({ worktrees: [worktree], truncated: false }),
    record: async (root: SessionRootJson) => root,
    create: pending,
    done: pending,
    remove: pending,
    archives: async () => ({ enabled: false, archives: [] }),
    // No worktree has a cleanup decision: the tree has no "could not be checked" note.
    cleanup: async () => [],
    restore: async () => {
      throw new RootsApiError("unavailable");
    },
  } as unknown as RootsApi;
}

/** The Changes tab: one changed file, two commits ahead of the base and four paths. */
function reviewApi(): ReviewApi {
  const path = (p: string, change: "added" | "modified", added: number, deleted: number) => ({
    path: p,
    change,
    kind: "text" as const,
    added,
    deleted,
  });
  const json = {
    workspace_id: CODE,
    worktree_id: WORKTREE,
    branch: BRANCH,
    head_oid: HEAD_OID,
    in_progress: false,
    entries: [
      {
        path: "src/search/SearchBox.tsx",
        change: "modified",
        kind: "text",
        digest: "d".repeat(64),
        added: 4,
        deleted: 1,
      },
    ],
    truncated: false,
    remote: null,
    remote_state: "none",
    remote_oid: null,
    pull_request_url: null,
    integration: {
      target_branch: "origin/main",
      target_oid: BASE_OID,
      merge_base: BASE_OID,
      fast_forward: false,
      ahead: 2,
      behind: 1,
      commits: [
        { oid: "1".repeat(40), subject: "Debounce the search input", committed_at: AT },
        { oid: "2".repeat(40), subject: "Add the search box to the header", committed_at: AT },
      ],
      commits_truncated: false,
      paths: [
        path("src/search/SearchBox.tsx", "added", 84, 0),
        path("src/components/Header.tsx", "modified", 12, 3),
        path("src/styles/header.css", "modified", 9, 2),
        path("tests/search.test.tsx", "added", 120, 0),
      ],
      paths_truncated: false,
    },
  } as unknown as ReviewJson;
  return {
    review: async () => json,
    view: pending,
    commit: pending,
    integrate: pending,
    push: pending,
    check: pending,
  } as unknown as ReviewApi;
}

/** The worktree's git health: two commits ahead of the base, one behind, nothing uncommitted. */
function syncApi(): SyncApi {
  const row = {
    worktree_id: WORKTREE,
    branch: BRANCH,
    head_oid: HEAD_OID,
    changes: 0,
    truncated: false,
    conflicts: 0,
    operation: null,
    base_ahead: 2,
    base_behind: 1,
    remote: { name: "origin", state: "ready", ahead: 0, behind: 0 },
  } as HealthWorktreeJson;
  return {
    health: async (workspaceId: string, worktreeId?: string | null): Promise<HealthJson> => ({
      workspace_id: workspaceId,
      base: { name: "origin/main", oid: BASE_OID, remote: "origin" },
      main: worktreeId ? null : { branch: "main", changes: 0, truncated: false },
      worktrees: [row],
    }),
    fetch: pending,
    update: pending,
    abort: pending,
  } as unknown as SyncApi;
}

/** An open pull request with a passing lint check, a failing e2e check and a running unit check. */
function pull(): PullJson {
  const run = (name: string, conclusion: string | null) => ({
    name,
    kind: "check_run" as const,
    status: conclusion === null ? "IN_PROGRESS" : "COMPLETED",
    conclusion,
    link: null,
  });
  return {
    number: 128,
    title: "Add a search box",
    url: "https://github.com/acme/app/pull/128",
    state: "OPEN",
    is_draft: false,
    review_decision: "REVIEW_REQUIRED",
    head_ref_name: BRANCH,
    head_ref_oid: HEAD_OID,
    updated_at: AT,
    checks: [run("lint", "SUCCESS"), run("e2e / narrow-layout", "FAILURE"), run("unit", null)],
    mergeable: "MERGEABLE",
    merge_state: "UNSTABLE",
    base_ref_name: "main",
  } as PullJson;
}

function pullsApi(): PullsApi {
  const status = () => ({ pull: pull(), others: [] as number[], head_matches: true });
  return {
    status: async () => status(),
    comments: async () => ({
      ...status(),
      reviews: [],
      comments: [],
      line_comments: [],
      cut: false,
    }),
    project: async (workspaceId: string) => ({
      workspace_id: workspaceId,
      worktrees: [{ worktree_id: WORKTREE, ...status() }],
    }),
  } as unknown as PullsApi;
}

/** The vault shell with the "app" code project listed beside the vault. */
export function withCodeProject(shell: ReturnType<typeof vaultShell>): void {
  shell.data.workspaces = {
    ...shell.data.workspaces,
    workspaces: [
      ...shell.data.workspaces.workspaces,
      workspaceFixture({
        workspace_id: CODE,
        kind: "code",
        name: "app",
        root: "C:\\work\\app",
        root_physical_id: "physical-app",
      }),
    ],
  };
}

/** The App props that turn Projects on, over the fakes above; the placeholders never answer. */
export function codeProps(): Pick<
  AppProps,
  "codeApi" | "rootsApi" | "reviewApi" | "syncApi" | "pullsApi"
> {
  return {
    codeApi: {
      tree: pending,
      file: pending,
      search: pending,
      changes: pending,
      diff: pending,
      save: pending,
    },
    rootsApi: rootsApi(),
    reviewApi: reviewApi(),
    syncApi: syncApi(),
    pullsApi: pullsApi(),
  };
}
