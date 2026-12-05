/**
 * Shared reach for the app tests that used the Code view: a listed chat to open (the Files tab and
 * the Projects pages follow the chat in front), the right sidebar's Files tab, and the Projects
 * icon. Each helper drives the real `App`. Also the fake pull request and storage clients the
 * Projects tests give it.
 */
import { act, fireEvent, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import { type FakeRest, fakeRest, sessionRow } from "../../accept/m3b/fakes";
import type { PrActionsApi } from "../../clients/code/prActionsApi";
import type { PullJson, PullStatusJson, PullsApi } from "../../clients/code/pullsApi";
import { type RootsApi, RootsApiError } from "../../clients/code/rootsApi";
import type {
  ReclaimJson,
  ReclaimPreviewJson,
  StorageApi,
  StorageJson,
} from "../../clients/code/storageApi";

export const CODE_CHAT = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

/** A rest client listing one chat, for the tests that need a selected chat. */
export function restWithChat(data: Parameters<typeof fakeRest>[0] = {}): FakeRest {
  return fakeRest({
    ...data,
    sessions: [sessionRow({ session_id: CODE_CHAT, title: "Code chat" }), ...(data.sessions ?? [])],
  });
}

async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}

async function press(element: Element): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
  await settle();
}

/** Opens the listed chat `id` from the rail, or from the Sessions drawer in a narrow window. */
export async function openListedChat(id: string = CODE_CHAT): Promise<void> {
  const row = () => document.querySelector(`.sess[data-session-id="${id}"]`);
  if (!row()) await press(screen.getByRole("button", { name: "Sessions and agents" }));
  await press(row() as Element);
}

/** Selects the right sidebar's Files tab, opening the drawer first when the sidebar is one. */
export async function openFilesTab(): Promise<HTMLElement> {
  if (!screen.queryByRole("tablist", { name: "Right sidebar" }))
    await press(screen.getByRole("button", { name: "VIKI panel" }));
  const tab = within(screen.getByRole("tablist", { name: "Right sidebar" })).getByRole("tab", {
    name: "Files",
  });
  await press(tab);
  const panel = document.getElementById(tab.getAttribute("aria-controls") ?? "");
  if (!panel) throw new Error("no panel for Files");
  return panel;
}

/** The Projects icon in the Destinations row. */
export async function openProjects(): Promise<void> {
  const icons = within(screen.getByRole("navigation", { name: "Destinations" }));
  await press(icons.getByRole("button", { name: "Projects" }));
}

/** A roots client that knows no worktrees and records nothing: it turns Projects on. */
export function emptyRootsApi(): RootsApi {
  return {
    roots: async () => ({ roots: [], truncated: false }),
    worktrees: async () => ({ worktrees: [], truncated: false }),
    record: vi.fn(async (root) => root) as RootsApi["record"],
    create: vi.fn() as RootsApi["create"],
    done: vi.fn(),
    remove: vi.fn(),
    archives: vi.fn(async () => ({ enabled: false, archives: [] })),
    cleanup: vi.fn(async () => {
      throw new RootsApiError("unavailable");
    }),
    restore: vi.fn(async () => {
      throw new RootsApiError("unavailable");
    }),
  };
}

/** An open, ready pull request #41 of viki/fix-login at `head`, with no checks and approved. */
export function pullJson(head: string, over: Partial<PullJson> = {}): PullJson {
  return {
    number: 41,
    title: "Fix login",
    url: "https://github.com/o/r/pull/41",
    state: "OPEN",
    is_draft: false,
    review_decision: "APPROVED",
    head_ref_name: "viki/fix-login",
    head_ref_oid: head,
    updated_at: null,
    checks: [],
    mergeable: "MERGEABLE",
    merge_state: "CLEAN",
    base_ref_name: "main",
    ...over,
  };
}

/** A pulls client whose every read answers `state.pull` for worktree `worktreeId`, its head
 * matching; a test changes `state.pull` to change what the next read answers. */
export function fakePullsApi(worktreeId: string, pull: PullJson | null) {
  const state = { pull };
  const status = (): PullStatusJson => ({ pull: state.pull, others: [], head_matches: true });
  const api = {
    status: vi.fn(async () => status()),
    comments: vi.fn(async () => ({
      ...status(),
      reviews: [],
      comments: [],
      line_comments: [],
      cut: false,
    })),
    project: vi.fn(async (workspaceId: string) => ({
      workspace_id: workspaceId,
      worktrees: [{ worktree_id: worktreeId, ...status() }],
    })),
  } satisfies PullsApi;
  return { api, state };
}

const GB = 1024 ** 3;

/** A storage read with one measured worktree `worktreeId` in the work home: a 2 GB tree, 300 MB
 * of scratch, 14 GB of a 20 GB budget used and 61 GB free. */
export function storageJson(worktreeId: string, workspaceId: string): StorageJson {
  return {
    measured_at: "2026-12-05T10:00:00.000Z",
    measuring: false,
    work_home: {
      bytes: 14 * GB,
      complete: true,
      free_bytes: 61 * GB,
      floor_bytes: 5 * GB,
      budget_bytes: 20 * GB,
      over_budget: false,
    },
    session_temp: { bytes: null, folders: 0 },
    worktrees: [
      {
        worktree_id: worktreeId,
        workspace_id: workspaceId,
        in_home: true,
        tree_bytes: 2 * GB,
        scratch_bytes: 300 * 1024 ** 2,
        measured_at: "2026-12-05T10:00:00.000Z",
        state: "measured",
      },
    ],
  };
}

/** A storage client reading `storageJson`, previewing one tree's `node_modules/` under `token`,
 * and reclaiming whatever a test scripts (by default, that tree). */
export function fakeStorageApi(worktreeId: string, workspaceId: string, token: string) {
  const preview: ReclaimPreviewJson = {
    token,
    expires_at: "2026-12-05T10:10:00.000Z",
    bytes: 1_900_000_000,
    worktrees: [
      {
        worktree_id: worktreeId,
        workspace_id: workspaceId,
        bytes: 1_900_000_000,
        entries: [{ name: "node_modules/", bytes: 1_900_000_000 }],
        more: 0,
      },
    ],
    skipped: [],
  };
  return {
    read: vi.fn(async (_signal?: AbortSignal) => storageJson(worktreeId, workspaceId)),
    preview: vi.fn(async (_signal?: AbortSignal) => preview),
    reclaim: vi.fn(
      async (_token: string, _signal?: AbortSignal): Promise<ReclaimJson> => ({
        bytes: 1_900_000_000,
        worktrees: [
          {
            worktree_id: worktreeId,
            outcome: "reclaimed",
            bytes: 1_900_000_000,
            deleted: 1,
            left: 0,
          },
        ],
      }),
    ),
  } satisfies StorageApi;
}

/** A pull request writes client that answers nothing until a test scripts it. */
export function fakePrActionsApi() {
  return {
    create: vi.fn<PrActionsApi["create"]>(),
    ready: vi.fn<PrActionsApi["ready"]>(),
    merge: vi.fn<PrActionsApi["merge"]>(),
  } satisfies PrActionsApi;
}
