/**
 * Shared reach for the app tests that used the Code view: a listed chat to open (the Files tab and
 * the Projects pages follow the chat in front), the right sidebar's Files tab, and the Projects
 * icon. Each helper drives the real `App`. Also the fake pull request clients the Projects tests
 * give it.
 */
import { act, fireEvent, screen, within } from "@testing-library/react";
import { vi } from "vitest";
import { type FakeRest, fakeRest, sessionRow } from "../../accept/m3b/fakes";
import type { PrActionsApi } from "../../clients/code/prActionsApi";
import type { PullJson, PullStatusJson, PullsApi } from "../../clients/code/pullsApi";
import { type RootsApi, RootsApiError } from "../../clients/code/rootsApi";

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

/** A pull request writes client that answers nothing until a test scripts it. */
export function fakePrActionsApi() {
  return {
    create: vi.fn<PrActionsApi["create"]>(),
    ready: vi.fn<PrActionsApi["ready"]>(),
    merge: vi.fn<PrActionsApi["merge"]>(),
  } satisfies PrActionsApi;
}
