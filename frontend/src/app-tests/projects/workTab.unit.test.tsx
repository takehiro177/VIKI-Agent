/**
 * The Work tab of a worktree chat as App wires it: the worktree card, the pull request, Changes and
 * Commits, no vault tiles, the status bar keeping the counts, the tab's mark when the stage is Needs
 * you, and the rules for when GitHub and git are read at all. The pieces have their own suites in
 * components/RightRail; this file pins what App decides.
 *
 * Read rules (AC-7, AC-8): one pull request read on selecting Work, one when a reply lands, one each
 * 60 s while the pull request is open; none while another tab is selected, none while the sidebar is
 * closed (narrow window, drawer shut), none while the document is hidden, none for a chat that is
 * not in a worktree.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { emptyRails, fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { PullJson } from "../../clients/code/pullsApi";
import type { ReviewApi, ReviewJson } from "../../clients/code/reviewApi";
import {
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import type { HealthJson, HealthWorktreeJson, SyncApi } from "../../clients/code/syncApi";
import type { Envelope, EventMap, Rails } from "../../protocol";
import { resetRoots } from "../../state/sessionRoots";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import { fakePullsApi, pullJson } from "./testProjects";

const CODE_ID = "55555555-5555-4555-8555-555555555555";
const WORKTREE_ID = "77777777-7777-4777-8777-777777777777";
const TREE_SESSION = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MAIN_SESSION = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const AT = "2026-12-04T00:00:00Z";
const BASE_OID = "a".repeat(40);
const HEAD = "b".repeat(40);
const USAGE = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };

beforeEach(() => {
  window.sessionStorage.clear();
  resetRoots();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  // Hand the visibility getters back to the prototype's own.
  Reflect.deleteProperty(document, "visibilityState");
  Reflect.deleteProperty(document, "hidden");
  window.sessionStorage.clear();
  resetRoots();
});

const worktree: WorktreeJson = {
  worktree_id: WORKTREE_ID,
  workspace_id: CODE_ID,
  branch: "viki/fix-login",
  base_oid: BASE_OID,
  path: "C:/home/me/work/app/fix-login",
  state: "ready",
  created_at: AT,
  updated_at: AT,
  origin: "ui",
  name: "fix-login",
  purpose: "Login fails on Safari",
  pinned: false,
  card: null,
};

const SEEDED: SessionRootJson[] = [
  { session_id: TREE_SESSION, workspace_id: CODE_ID, worktree_id: WORKTREE_ID },
  { session_id: MAIN_SESSION, workspace_id: CODE_ID, worktree_id: null },
];

function rootsApi(): RootsApi {
  return {
    roots: async () => ({ roots: [...SEEDED], truncated: false }),
    worktrees: async () => ({ worktrees: [worktree], truncated: false }),
    record: vi.fn(async (root: SessionRootJson) => root) as RootsApi["record"],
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

function shellApi() {
  const vault = workspaceFixture();
  const code: WorkspaceJson = workspaceFixture({
    workspace_id: CODE_ID,
    kind: "code",
    name: "app",
    root: "C:/code/app",
    root_physical_id: "12:34",
  });
  return fakeShellApi({
    settings: settingsFixture({ "onboarding.completed": true }),
    capabilities: capabilitiesFixture({
      workspace: {
        active: {
          id: FAKE_WORKSPACE_ID,
          name: vault.name,
          kind: "vault",
          policy: "ordinary",
          source: "created",
          layout: "unknown",
          aliased: false,
          root_available: true,
        },
        chat_only: false,
        selected_id: FAKE_WORKSPACE_ID,
        // A vault is active, so the vault surfaces (tiles, counts) exist.
        shared_scratch: false,
      },
    }),
    workspaces: {
      ...listingFixture([vault, code]),
      active_id: FAKE_WORKSPACE_ID,
      selected_id: FAKE_WORKSPACE_ID,
      selected_by: "registration",
      chat_only: false,
    },
  });
}

/** A review answer: two changed files, one uncommitted, and two commits ahead of the base. */
function reviewJson(): ReviewJson {
  return {
    workspace_id: CODE_ID,
    worktree_id: WORKTREE_ID,
    branch: "viki/fix-login",
    head_oid: HEAD,
    in_progress: false,
    entries: [
      {
        path: "src/auth.ts",
        change: "modified",
        kind: "text",
        digest: "d".repeat(64),
        added: 5,
        deleted: 2,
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
      behind: 0,
      commits: [
        { oid: "1".repeat(40), subject: "Fix the redirect", committed_at: AT },
        { oid: "2".repeat(40), subject: "Cover Safari", committed_at: AT },
      ],
      commits_truncated: false,
      paths: [
        { path: "src/auth.ts", change: "modified", kind: "text", added: 80, deleted: 4 },
        { path: "src/login.ts", change: "added", kind: "text", added: 12, deleted: 0 },
      ],
      paths_truncated: false,
    },
  };
}

function railsJson(): Rails {
  return {
    ...emptyRails(),
    counts: { knowledge: 41, sources: 7, inbox: 3 },
    git: {
      state: "known",
      ref_state: "branch",
      branch: "main",
      head: "abc1234",
      committed_at: "2026-12-06T09:00:00Z",
      dirty: 3,
    },
  };
}

function healthRow(over: Partial<HealthWorktreeJson> = {}): HealthWorktreeJson {
  return {
    worktree_id: WORKTREE_ID,
    branch: "viki/fix-login",
    head_oid: HEAD,
    changes: 0,
    truncated: false,
    conflicts: 0,
    operation: null,
    base_ahead: 0,
    base_behind: 0,
    remote: { name: "origin", state: "ready", ahead: 0, behind: 0 },
    ...over,
  };
}

function syncApi(row: HealthWorktreeJson): SyncApi {
  return {
    health: vi.fn(
      async (workspaceId: string, worktreeId?: string | null): Promise<HealthJson> => ({
        workspace_id: workspaceId,
        base: { name: "origin/main", oid: BASE_OID, remote: "origin" },
        main: worktreeId ? null : { branch: "main", changes: 0, truncated: false },
        worktrees: workspaceId === CODE_ID ? [row] : [],
      }),
    ),
    fetch: vi.fn(),
    update: vi.fn(),
    abort: vi.fn(),
  } as unknown as SyncApi;
}

const pending = () => new Promise<never>(() => {});

interface Setup {
  pull?: PullJson | null;
  over?: Partial<AppProps>;
}

function mount({ pull = pullJson(HEAD), over = {} }: Setup = {}) {
  const { viki, socket } = fakeViki();
  const pulls = fakePullsApi(WORKTREE_ID, pull);
  const review = vi.fn(async () => reviewJson());
  const reviewApi = {
    review,
    view: pending,
    commit: pending,
    integrate: pending,
    push: pending,
    check: pending,
  } as unknown as ReviewApi;
  const rest = fakeRest({
    sessions: [
      sessionRow({ session_id: TREE_SESSION, title: "Tree chat" }),
      sessionRow({ session_id: MAIN_SESSION, title: "Main chat" }),
    ],
    rails: railsJson(),
  });
  render(
    <App
      viki={viki}
      rest={rest}
      durable={fakeDurable()}
      shell={shellApi()}
      codeApi={{
        tree: pending,
        file: pending,
        search: pending,
        changes: pending,
        diff: pending,
        save: pending,
      }}
      rootsApi={rootsApi()}
      reviewApi={reviewApi}
      pullsApi={pulls.api}
      {...over}
    />,
  );
  act(() => socket.open());
  return { viki, socket, pulls, review, rest };
}

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}

/** Waits for the first rails read to land, so the vault counts and tiles exist. */
async function railsRead(rest: { calls: string[] }): Promise<void> {
  await waitFor(() => expect(rest.calls).toContain("rails"));
  await settled();
}

async function click(element: Element) {
  await act(async () => {
    fireEvent.click(element);
  });
  await settled();
}

async function openChat(id: string) {
  await click(document.querySelector(`.sess[data-session-id="${id}"]`) as Element);
}

const tablist = () => screen.queryByRole("tablist", { name: "Right sidebar" });

/** Selects the sidebar's tab `name`, opening the drawer first when the sidebar is one. */
async function railTab(name: string): Promise<HTMLElement> {
  if (!tablist()) await click(screen.getByRole("button", { name: "VIKI panel" }));
  // A marked tab's name carries the mark's words after its label.
  const tab = within(tablist() as HTMLElement).getByRole("tab", { name: new RegExp(`^${name}`) });
  await click(tab);
  const panel = document.getElementById(tab.getAttribute("aria-controls") ?? "");
  if (!panel) throw new Error(`no panel for ${name}`);
  return panel;
}

let seq = 0;
function frame<K extends keyof EventMap>(sessionId: string, type: K, data: EventMap[K]): Envelope {
  seq += 1;
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type,
    session_id: sessionId,
    seq,
    data,
  } as Envelope;
}

/** One finished turn in `sessionId`: the cue App reads as "a reply landed". */
async function reply(socket: { receive: (m: unknown) => void }, sessionId: string, turn: string) {
  await act(async () => {
    socket.receive(frame(sessionId, "turn.started", { turn_id: turn }));
    socket.receive(
      frame(sessionId, "turn.done", {
        status: "success",
        usage: USAGE,
        context_percent: null,
        duration_ms: 1,
      }),
    );
  });
  await settled();
}

/** A viewport of `width` px, able to announce a resize the way a window does. */
function stubViewport(width: number) {
  let current = width;
  const listeners = new Map<string, Set<(event: MediaQueryListEvent) => void>>();
  const matches = (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)?.[1];
    return min !== undefined && current >= Number(min);
  };
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    get matches(): boolean {
      return matches(query);
    },
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      const registered = listeners.get(query) ?? new Set();
      registered.add(listener);
      listeners.set(query, registered);
    },
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.get(query)?.delete(listener);
    },
  }));
  return {
    resizeTo(next: number): void {
      const before = new Map([...listeners.keys()].map((query) => [query, matches(query)]));
      current = next;
      act(() => {
        for (const [query, registered] of listeners) {
          if (before.get(query) === matches(query)) continue;
          const event = Object.assign(new Event("change"), {
            media: query,
            matches: matches(query),
          });
          for (const listener of [...registered]) listener(event);
        }
      });
    },
  };
}

/** The document reports `state` and says so, as a window does when it is minimised or restored. */
function setVisibility(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => state === "hidden" });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

test("a worktree chat's Work tab shows the card, the pull request, Changes and Commits, and no tiles", async () => {
  const { pulls, rest } = mount();
  await railsRead(rest);
  await openChat(TREE_SESSION);
  const work = await railTab("Work");

  const card = within(work).getByRole("region", { name: "fix-login" });
  expect(within(card).getByText("viki/fix-login from aaaaaaaaaaaa")).toBeTruthy();
  // The card's why line is the stage's own words.
  expect(card.textContent).toContain("Checks passed and the pull request is ready to merge.");

  expect(pulls.api.project).toHaveBeenCalledTimes(1);
  expect(within(work).getByText("#41")).toBeTruthy();
  expect(within(work).getByText("Fix login")).toBeTruthy();
  expect(within(work).getByRole("button", { name: "Open on GitHub" })).toBeTruthy();

  expect(within(work).getByText("Changes")).toBeTruthy();
  expect(within(work).getByText("2 files · +97 −6")).toBeTruthy();
  expect(within(work).getByText("auth.ts")).toBeTruthy();
  expect(within(work).getByText("Commits")).toBeTruthy();
  expect(within(work).getByText("2 ahead of origin/main")).toBeTruthy();

  // A worktree chat draws no vault tiles, so the status bar keeps the counts.
  expect(work.querySelector(".tile")).toBeNull();
  expect(document.querySelector('[data-region="statusbar"]')?.textContent).toContain(
    "41 knowledge · 7 sources · inbox 3",
  );
});

test("a main-checkout chat's Work tab keeps its tiles and the status bar leaves the counts to them", async () => {
  const { rest } = mount();
  await railsRead(rest);
  await openChat(MAIN_SESSION);
  const work = await railTab("Work");
  expect(work.querySelector(".tile")).not.toBeNull();
  expect(document.querySelector('[data-region="statusbar"]')?.textContent).not.toContain(
    "41 knowledge",
  );
});

test("the card adds the arrows ahead and behind the base once the project's git is read", async () => {
  mount({ over: { syncApi: syncApi(healthRow({ base_ahead: 3, base_behind: 1 })) } });
  await settled();
  // The Projects page is what reads a project's git health.
  await click(
    within(screen.getByRole("navigation", { name: "Destinations" })).getByRole("button", {
      name: "Projects",
    }),
  );
  await settled();
  await click(
    within(screen.getByRole("navigation", { name: "Destinations" })).getByRole("button", {
      name: "Chat",
    }),
  );
  await openChat(TREE_SESSION);
  const work = await railTab("Work");
  expect(within(work).getByText("viki/fix-login from aaaaaaaaaaaa", { exact: false })).toBeTruthy();
  expect(work.querySelector(".work-arrows")?.textContent).toBe("↑3 ↓1");
});

test("a worktree chat draws no vault 'uncommitted' line above its card; a main-checkout chat keeps it", async () => {
  const { rest } = mount();
  await railsRead(rest);
  await openChat(TREE_SESSION);
  const tree = await railTab("Work");
  expect(tree.querySelector(".rail-uncommitted")).toBeNull();
  await openChat(MAIN_SESSION);
  const main = await railTab("Work");
  expect(main.querySelector(".rail-uncommitted")?.textContent).toBe("3 uncommitted");
});

test("the card's reason names failed checks or a requested change on the pull request", async () => {
  const failing = {
    name: "unit",
    kind: "check_run" as const,
    status: "COMPLETED" as const,
    conclusion: "FAILURE" as const,
    link: null,
  };
  mount({ pull: pullJson(HEAD, { checks: [failing, { ...failing, name: "lint" }] }) });
  await settled();
  await openChat(TREE_SESSION);
  const work = await railTab("Work");
  expect(work.textContent).toContain("2 checks failed on pull request #41.");
  expect(work.textContent).not.toContain("A card waits in a chat here.");
  cleanup();
  mount({ pull: pullJson(HEAD, { review_decision: "CHANGES_REQUESTED" }) });
  await settled();
  await openChat(TREE_SESSION);
  const again = await railTab("Work");
  expect(again.textContent).toContain("Changes were requested on pull request #41.");
});

test("the Work tab carries the Needs you mark when the stage is Needs you, and none otherwise", async () => {
  mount({ over: { syncApi: syncApi(healthRow({ conflicts: 2, operation: "merge" })) } });
  await settled();
  await click(
    within(screen.getByRole("navigation", { name: "Destinations" })).getByRole("button", {
      name: "Projects",
    }),
  );
  await settled();
  await click(
    within(screen.getByRole("navigation", { name: "Destinations" })).getByRole("button", {
      name: "Chat",
    }),
  );
  await openChat(TREE_SESSION);
  await railTab("Work");
  const tab = within(tablist() as HTMLElement).getByRole("tab", { name: /Work/ });
  expect(tab.querySelector(".rail-tab-mark .needs-mark")).not.toBeNull();
  expect(tab.textContent).toContain("Needs you");
  const home = within(tablist() as HTMLElement).getByRole("tab", { name: "Home" });
  expect(home.querySelector(".rail-tab-mark")).toBeNull();
});

test("a Work tab without a Needs you stage has no mark", async () => {
  mount();
  await settled();
  await openChat(TREE_SESSION);
  await railTab("Work");
  expect(document.querySelector(".rail-tab-mark")).toBeNull();
});

test("a Changes row opens the worktree's page in Projects", async () => {
  mount();
  await settled();
  await openChat(TREE_SESSION);
  const work = await railTab("Work");
  await click(within(work).getByText("auth.ts"));
  expect(
    within(screen.getByRole("navigation", { name: "Destinations" }))
      .getByRole("button", { name: "Projects" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(screen.getByRole("region", { name: "fix-login" }).querySelector("h2")?.textContent).toBe(
    "fix-login",
  );
});

test("the pull request opens through the app's own link opener", async () => {
  const { viki } = mount();
  const open = vi.spyOn(viki.actions, "openUrl").mockImplementation(() => {});
  await settled();
  await openChat(TREE_SESSION);
  const work = await railTab("Work");
  await click(within(work).getByRole("button", { name: "Open on GitHub" }));
  expect(open).toHaveBeenCalledWith("https://github.com/o/r/pull/41");
});

test("nothing is read for the pull request or the branch while Home is selected", async () => {
  const { pulls, review } = mount();
  await settled();
  await openChat(TREE_SESSION);
  await settled();
  expect(pulls.api.project).not.toHaveBeenCalled();
  expect(review).not.toHaveBeenCalled();
});

test("selecting Work reads the pull request and the changes once, and a reply reads each once more", async () => {
  const { pulls, review, socket } = mount();
  await settled();
  await openChat(TREE_SESSION);
  await railTab("Work");
  expect(pulls.api.project).toHaveBeenCalledTimes(1);
  expect(review).toHaveBeenCalledTimes(1);
  expect(review).toHaveBeenLastCalledWith(CODE_ID, WORKTREE_ID, expect.any(AbortSignal), {
    range: "base",
  });

  await reply(socket, TREE_SESSION, "t1");
  expect(pulls.api.project).toHaveBeenCalledTimes(2);
  expect(review).toHaveBeenCalledTimes(2);
});

test("with another tab selected, a reply reads nothing", async () => {
  const { pulls, review, socket } = mount();
  await settled();
  await openChat(TREE_SESSION);
  await railTab("Work");
  await railTab("Files");
  expect(pulls.api.project).toHaveBeenCalledTimes(1);

  await reply(socket, TREE_SESSION, "t1");
  expect(pulls.api.project).toHaveBeenCalledTimes(1);
  expect(review).toHaveBeenCalledTimes(1);
});

test("with the sidebar closed in a narrow window, a reply reads nothing, and showing it reads once", async () => {
  const viewport = stubViewport(1400);
  const { pulls, review, socket } = mount();
  await settled();
  await openChat(TREE_SESSION);
  await railTab("Work");
  expect(pulls.api.project).toHaveBeenCalledTimes(1);

  // Below 1280 px the sidebar is a drawer, and a shut one is not on screen.
  viewport.resizeTo(1000);
  await settled();
  expect(tablist()).toBeNull();
  await reply(socket, TREE_SESSION, "t1");
  expect(pulls.api.project).toHaveBeenCalledTimes(1);
  expect(review).toHaveBeenCalledTimes(1);

  viewport.resizeTo(1400);
  await settled();
  expect(pulls.api.project).toHaveBeenCalledTimes(2);
  expect(review).toHaveBeenCalledTimes(2);
});

test("with the document hidden, a reply reads nothing, and showing it again reads once", async () => {
  const { pulls, review, socket } = mount();
  await settled();
  await openChat(TREE_SESSION);
  await railTab("Work");
  expect(pulls.api.project).toHaveBeenCalledTimes(1);
  expect(review).toHaveBeenCalledTimes(1);

  setVisibility("hidden");
  await settled();
  await reply(socket, TREE_SESSION, "t1");
  expect(pulls.api.project).toHaveBeenCalledTimes(1);
  expect(review).toHaveBeenCalledTimes(1);

  setVisibility("visible");
  await settled();
  expect(pulls.api.project).toHaveBeenCalledTimes(2);
  expect(review).toHaveBeenCalledTimes(2);
});

test("a chat that is not in a worktree reads neither the pull request nor the changes", async () => {
  const { pulls, review, socket } = mount();
  await settled();
  await openChat(MAIN_SESSION);
  const work = await railTab("Work");
  await reply(socket, MAIN_SESSION, "t1");
  expect(pulls.api.project).not.toHaveBeenCalled();
  expect(review).not.toHaveBeenCalled();
  expect(work.textContent).not.toContain("Open on GitHub");
});

test("an open pull request is read again each minute, and a merged one is not", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { pulls } = mount();
  await settled();
  await openChat(TREE_SESSION);
  await railTab("Work");
  expect(pulls.api.project).toHaveBeenCalledTimes(1);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(59_000);
  });
  expect(pulls.api.project).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1_000);
  });
  await settled();
  expect(pulls.api.project).toHaveBeenCalledTimes(2);

  // The next answer says merged: the timer is not armed again.
  pulls.state.pull = pullJson(HEAD, { state: "MERGED" });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  await settled();
  expect(pulls.api.project).toHaveBeenCalledTimes(3);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300_000);
  });
  expect(pulls.api.project).toHaveBeenCalledTimes(3);
});

test("with the docked sidebar collapsed by its separator, nothing is read, and expanding it reads once", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { pulls, review, socket } = mount();
  await settled();
  await openChat(TREE_SESSION);
  await railTab("Work");
  expect(pulls.api.project).toHaveBeenCalledTimes(1);
  expect(review).toHaveBeenCalledTimes(1);

  const separator = screen.getByRole("separator", { name: "Resize right rail" });
  await act(async () => {
    fireEvent.keyDown(separator, { key: "Enter" });
  });
  await settled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  await reply(socket, TREE_SESSION, "t1");
  expect(pulls.api.project).toHaveBeenCalledTimes(1);
  expect(review).toHaveBeenCalledTimes(1);

  await act(async () => {
    fireEvent.keyDown(separator, { key: "Enter" });
  });
  await settled();
  expect(pulls.api.project).toHaveBeenCalledTimes(2);
  expect(review).toHaveBeenCalledTimes(2);
});
