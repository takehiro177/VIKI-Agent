/**
 * The Work tab of a worktree chat as App wires it: the worktree card, the pull request, Changes and
 * Commits, no vault tiles, the status bar keeping the counts, the tab's mark when the stage is Needs
 * you, and the rules for when GitHub and git are read at all. The pieces have their own suites in
 * components/RightRail; this file pins what App decides.
 *
 * Read rules (AC-7, AC-8): one pull request read on selecting Work, one when a reply lands, one each
 * 60 s while the pull request is open; none while another tab is selected, none while the sidebar is
 * closed (narrow window, drawer shut), none while the document is hidden or without a trusted checkout.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { emptyRails, fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { PolicyKind, WorkspaceJson } from "../../clients/app/shellApi";
import type { PullJson } from "../../clients/code/pullsApi";
import type { ReviewApi, ReviewJson } from "../../clients/code/reviewApi";
import {
  type RootsApi,
  RootsApiError,
  type SessionRootJson,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import type { HealthJson, HealthWorktreeJson, SyncApi } from "../../clients/code/syncApi";
import { t } from "../../i18n/t";
import type { Envelope, EventMap, Rails } from "../../protocol";
import { branchTree } from "../../state/branchTree";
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

// The real tree builder, counted: whether App builds the tree is not visible in the DOM once the
// section is not drawn.
vi.mock("../../state/branchTree", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/branchTree")>();
  return { ...actual, branchTree: vi.fn(actual.branchTree) };
});

const CODE_ID = "55555555-5555-4555-8555-555555555555";
const SECOND_ID = "66666666-6666-4666-8666-666666666666";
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
  vi.mocked(branchTree).mockClear();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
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

// The branch tree's other rows: one worktree with a chat of its own, one nobody works in.
const DARK_ID = "88888888-8888-4888-8888-888888888888";
const DOCS_ID = "99999999-9999-4999-8999-999999999999";
const DARK_SESSION = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
// A chat with no recorded root: it works in the active vault.
const VAULT_SESSION = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const darkMode: WorktreeJson = {
  ...worktree,
  worktree_id: DARK_ID,
  branch: "viki/dark-mode",
  name: "dark-mode",
  purpose: "Dark theme",
  path: "C:/home/me/work/app/dark-mode",
};
const docsCleanup: WorktreeJson = {
  ...worktree,
  worktree_id: DOCS_ID,
  branch: "viki/docs-cleanup",
  name: "docs-cleanup",
  purpose: "Tidy the docs",
  path: "C:/home/me/work/app/docs-cleanup",
};
const WIDE_ROOTS: SessionRootJson[] = [
  ...SEEDED,
  { session_id: DARK_SESSION, workspace_id: CODE_ID, worktree_id: DARK_ID },
];

function rootsApi(
  seeded: readonly SessionRootJson[] = SEEDED,
  listed: readonly WorktreeJson[] = [worktree],
): RootsApi {
  return {
    roots: async () => ({ roots: [...seeded], truncated: false }),
    worktrees: async () => ({ worktrees: [...listed], truncated: false }),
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

/** `policy` other than "ordinary" makes the code folder a project that is not trusted. */
function shellApi(policy: PolicyKind = "ordinary", shared = false) {
  const vault = workspaceFixture({ policy: shared ? "protected" : "ordinary" });
  const code: WorkspaceJson = workspaceFixture({
    workspace_id: CODE_ID,
    kind: "code",
    name: "app",
    root: "C:/code/app",
    root_physical_id: "12:34",
    policy,
  });
  const settings = settingsFixture({ "onboarding.completed": true });
  return fakeShellApi({
    settings: {
      ...settings,
      effective: {
        ...settings.effective,
        ...(shared ? { "chat.workspace_ids": JSON.stringify([CODE_ID, SECOND_ID]) } : {}),
      },
    },
    capabilities: capabilitiesFixture({
      workspace: {
        active: {
          id: FAKE_WORKSPACE_ID,
          name: vault.name,
          kind: "vault",
          policy: vault.policy,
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
      ...listingFixture([
        vault,
        code,
        ...(shared
          ? [
              {
                ...code,
                workspace_id: SECOND_ID,
                name: "docs",
                root: "C:/code/docs",
                root_physical_id: "23:45",
              },
            ]
          : []),
      ]),
      active_id: FAKE_WORKSPACE_ID,
      selected_id: FAKE_WORKSPACE_ID,
      selected_by: "registration",
      chat_only: false,
    },
  });
}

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
  /** The roots the server knows and the worktrees it lists; the defaults are the fix-login pair. */
  seeded?: readonly SessionRootJson[];
  worktrees?: readonly WorktreeJson[];
  /** Listed chats beside the tree chat and the main chat. */
  sessions?: ReturnType<typeof sessionRow>[];
  /** The code folder's policy; anything but "ordinary" is a project that is not trusted. */
  policy?: PolicyKind;
  provider?: "claude" | "codex";
}

function mount({
  pull = pullJson(HEAD),
  over = {},
  seeded = SEEDED,
  worktrees = [worktree],
  sessions = [],
  policy = "ordinary",
  provider = "claude",
}: Setup = {}) {
  const { viki, socket } = fakeViki();
  const pulls = fakePullsApi(WORKTREE_ID, pull);
  const review = vi.fn(async (workspaceId: string, worktreeId: string | null) => ({
    ...reviewJson(),
    workspace_id: workspaceId,
    worktree_id: worktreeId,
    ...(worktreeId === null
      ? { branch: workspaceId === CODE_ID ? "main" : "docs-main", integration: null }
      : {}),
  }));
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
      sessionRow({ session_id: TREE_SESSION, title: "Tree chat", provider }),
      sessionRow({ session_id: MAIN_SESSION, title: "Main chat", provider }),
      ...sessions,
    ],
    rails: railsJson(),
  });
  render(
    <App
      viki={viki}
      rest={rest}
      durable={fakeDurable()}
      shell={shellApi(policy)}
      codeApi={{
        tree: pending,
        file: pending,
        search: pending,
        changes: pending,
        diff: pending,
        save: pending,
      }}
      rootsApi={rootsApi(seeded, worktrees)}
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

/** The store lets an unforced health read of a project start once per 10 s of `Date.now()`. The
 * test freezes the clock, so no wall time passes unless it moves it. */
function frozenClock(): { passGap(): void } {
  vi.useFakeTimers({ toFake: ["Date"] });
  return { passGap: () => vi.setSystemTime(new Date(Date.now() + 11_000)) };
}

const treeHead = (work: HTMLElement) =>
  within(work).queryByRole("button", { name: /^Branches · app/ });

function treeRow(work: HTMLElement, name: string): HTMLElement {
  const row = [...work.querySelectorAll(".work-tree-row")].find(
    (element) => element.querySelector(".work-tree-name")?.textContent === name,
  );
  if (!row) throw new Error(`no tree row ${name}`);
  return row as HTMLElement;
}

test.each(["claude", "codex"] as const)(
  "%s Work follows the focused session without reading shared or sibling checkouts",
  async (provider) => {
    const { rest, review, pulls } = mount({
      provider,
      over: { shell: shellApi("ordinary", true) },
      seeded: WIDE_ROOTS,
      worktrees: [worktree, darkMode, docsCleanup],
      sessions: [
        sessionRow({ session_id: VAULT_SESSION, title: "Vault", provider }),
        sessionRow({ session_id: DARK_SESSION, title: "Theme", provider }),
      ],
    });
    await railsRead(rest);
    await openChat(VAULT_SESSION);
    const work = await railTab("Work");
    expect(review).not.toHaveBeenCalled();
    expect(pulls.api.status).not.toHaveBeenCalled();
    expect(pulls.api.project).not.toHaveBeenCalled();
    expect(within(work).queryByRole("combobox")).toBeNull();
    expect(work.querySelector(".tile")).toBeNull();
    expect(work.textContent).not.toContain("Shared projects");
    await openChat(TREE_SESSION);
    expect(within(work).getByRole("region", { name: "fix-login" })).toBeTruthy();
    expect(work.textContent).not.toMatch(/dark-mode|docs-cleanup|Branches/);
    await openChat(DARK_SESSION);
    expect(work.textContent).not.toMatch(/fix-login|docs-cleanup|Branches|Fix login/);
    expect(within(work).getByRole("region", { name: "dark-mode" })).toBeTruthy();
    expect(review).toHaveBeenLastCalledWith(CODE_ID, DARK_ID, expect.any(AbortSignal), {
      range: "base",
    });
    await openChat(VAULT_SESSION);
    expect(work.textContent).not.toMatch(/dark-mode|auth.ts|Branches/);
    expect(review).toHaveBeenCalledTimes(2);
  },
);

test("Also in lets Work inspect only the recorded project and worktree pairs", async () => {
  const { rest, review } = mount({
    over: { shell: shellApi("ordinary", true) },
    seeded: [
      {
        session_id: TREE_SESSION,
        workspace_id: CODE_ID,
        worktree_id: WORKTREE_ID,
        additional_workspace_ids: [SECOND_ID],
        additional_worktree_ids: [DOCS_ID],
      },
    ],
    worktrees: [worktree, darkMode, { ...docsCleanup, workspace_id: SECOND_ID }],
  });
  await railsRead(rest);
  await openChat(TREE_SESSION);
  const work = await railTab("Work");
  const picker = within(work).getByRole<HTMLSelectElement>("combobox", {
    name: "Project and checkout",
  });
  expect([...picker.options].map((item) => item.value)).toEqual([
    `${CODE_ID}/${WORKTREE_ID}`,
    `${SECOND_ID}/${DOCS_ID}`,
  ]);
  fireEvent.change(picker, { target: { value: `${SECOND_ID}/${DOCS_ID}` } });
  await settled();
  expect(review).toHaveBeenLastCalledWith(SECOND_ID, DOCS_ID, expect.any(AbortSignal), {
    range: "base",
  });
  expect(work.textContent).not.toMatch(/dark-mode|main checkout|Shared projects|Open on GitHub/);
});

test.each(["removed", "creating", "removing", "kept"] as const)(
  "a %s worktree cannot fall through to a different checkout",
  async (state) => {
    const { rest, review, pulls } = mount({
      over: { shell: shellApi("ordinary", true) },
      worktrees: [{ ...worktree, state }, darkMode],
    });
    await railsRead(rest);
    await openChat(TREE_SESSION);
    const work = await railTab("Work");
    expect(work.textContent).not.toMatch(/dark-mode|main checkout|Shared projects/);
    expect(review).not.toHaveBeenCalled();
    expect(pulls.api.project).not.toHaveBeenCalled();
    expect(pulls.api.status).not.toHaveBeenCalled();
  },
);

test("a worktree chat's Overview tab ends with the branch tree, its own row marked here and not a button", async () => {
  const { rest } = mount({
    seeded: WIDE_ROOTS,
    worktrees: [worktree, darkMode],
    sessions: [sessionRow({ session_id: DARK_SESSION, title: "Dark chat" })],
  });
  await railsRead(rest);
  await openChat(TREE_SESSION);
  const work = await railTab("Overview");

  const head = treeHead(work);
  expect(head).not.toBeNull();
  const folds = [...work.querySelectorAll("section.work-fold")];
  expect(folds.at(-1)?.contains(head)).toBe(true);
  expect(folds.length).toBeGreaterThan(1);
  expect(folds.at(-1)?.querySelector(".work-fold-total")?.textContent).toBe("2");
  // The base line names the main checkout and is not a button.
  expect(within(work).getByText("main checkout")).toBeTruthy();

  const here = treeRow(work, "fix-login");
  expect(here.tagName).toBe("DIV");
  expect(here.getAttribute("aria-current")).toBe("true");
  expect(here.textContent).toContain("here");
  expect(treeRow(work, "dark-mode").tagName).toBe("BUTTON");
  // The chat working in dark-mode is named for a screen reader.
  expect(within(treeRow(work, "dark-mode")).getByRole("img", { name: "Dark chat" })).toBeTruthy();
});

test("a main-checkout chat's Overview tab shows the branch tree with no row marked here; a vault chat has none", async () => {
  const { rest } = mount({ sessions: [sessionRow({ session_id: VAULT_SESSION, title: "Vault" })] });
  await railsRead(rest);
  await openChat(MAIN_SESSION);
  const main = await railTab("Overview");
  expect(treeHead(main)).not.toBeNull();
  expect(main.querySelector(".work-tree-row[aria-current]")).toBeNull();
  expect(treeRow(main, "fix-login").tagName).toBe("BUTTON");

  await openChat(VAULT_SESSION);
  const vault = await railTab("Overview");
  expect(treeHead(vault)).toBeNull();
  expect(vault.textContent).not.toContain("Branches");
});

test("a tree row opens the chat working in that worktree; a row with no chat opens the worktree's page", async () => {
  const { rest } = mount({
    seeded: WIDE_ROOTS,
    worktrees: [worktree, darkMode, docsCleanup],
    sessions: [sessionRow({ session_id: DARK_SESSION, title: "Dark chat" })],
  });
  await railsRead(rest);
  await openChat(TREE_SESSION);
  const work = await railTab("Overview");
  await click(treeRow(work, "dark-mode"));
  // Still the chat view, now in the dark-mode chat: its card names that worktree.
  const again = await railTab("Overview");
  expect(within(again).getByRole("region", { name: "dark-mode" })).toBeTruthy();
  expect(
    within(screen.getByRole("navigation", { name: "Destinations" }))
      .getByRole("button", { name: "Chat" })
      .getAttribute("aria-current"),
  ).toBe("page");

  await click(treeRow(again, "docs-cleanup"));
  expect(
    within(screen.getByRole("navigation", { name: "Destinations" }))
      .getByRole("button", { name: "Projects" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(
    screen.getByRole("region", { name: "docs-cleanup" }).querySelector("h2")?.textContent,
  ).toBe("docs-cleanup");
});

test("the tree's fold survives a chat switch", async () => {
  const { rest } = mount();
  await railsRead(rest);
  await openChat(TREE_SESSION);
  const work = await railTab("Overview");
  expect(treeHead(work)?.getAttribute("aria-expanded")).toBe("true");
  await click(treeHead(work) as HTMLElement);
  expect(treeHead(work)?.getAttribute("aria-expanded")).toBe("false");
  expect(work.querySelector(".work-tree-row")).toBeNull();

  await openChat(MAIN_SESSION);
  const main = await railTab("Overview");
  expect(treeHead(main)?.getAttribute("aria-expanded")).toBe("false");
});

test("the branch tree is built only while Overview shows, and its fold is kept while Home is selected", async () => {
  const { rest, socket } = mount();
  await railsRead(rest);
  await openChat(TREE_SESSION);
  const work = await railTab("Overview");
  await click(treeHead(work) as HTMLElement);
  expect(treeHead(work)?.getAttribute("aria-expanded")).toBe("false");

  const home = await railTab("Home");
  vi.mocked(branchTree).mockClear();
  // A landed reply renders App again; nothing builds the tree for a tab that is not on screen.
  await reply(socket, TREE_SESSION, "t1");
  expect(branchTree).not.toHaveBeenCalled();
  expect(treeHead(home)).toBeNull();
  expect(document.body.textContent).not.toContain("Branches ·");

  const again = await railTab("Overview");
  expect(branchTree).toHaveBeenCalled();
  expect(treeHead(again)?.getAttribute("aria-expanded")).toBe("false");
});

test("the card's base is the project's base branch once its git is read, never the oid's digits", async () => {
  mount({ over: { syncApi: syncApi(healthRow()) } });
  await settled();
  await openChat(TREE_SESSION);
  const work = await railTab("Work");
  const card = within(work).getByRole("region", { name: "fix-login" });
  expect(within(card).getByText("viki/fix-login from main")).toBeTruthy();
  expect(card.textContent).not.toContain("aaaaaaaaaaaa");
});

test("a worktree chat's Work tab shows the card, the pull request, Changes and Commits, and no tiles", async () => {
  const { pulls, rest } = mount();
  await railsRead(rest);
  await openChat(TREE_SESSION);
  const work = await railTab("Work");

  const card = within(work).getByRole("region", { name: "fix-login" });
  expect(within(card).getByText("viki/fix-login from aaaaaaaaaaaa")).toBeTruthy();
  // The card's why line is the stage's own words; this pull request has no checks.
  expect(card.textContent).toContain("The pull request is ready to merge.");
  expect(card.textContent).not.toContain("Checks passed");

  expect(pulls.api.project).toHaveBeenCalledTimes(1);
  expect(work.querySelector(".branch-tree")).toBeNull();
  expect(work.querySelector(".work-pr-number")?.textContent).toBe("#41");
  expect(within(work).getByText("Fix login")).toBeTruthy();
  expect(within(work).getByRole("button", { name: "Open on GitHub" })).toBeTruthy();

  expect(within(work).getByText("Changes")).toBeTruthy();
  expect(within(work).getByText("2 files · +97 −6")).toBeTruthy();
  expect(within(work).getByText("auth.ts")).toBeTruthy();
  expect(within(work).getByText("Commits")).toBeTruthy();
  expect(within(work).getByText("2 ahead of origin/main")).toBeTruthy();

  // Keep the worktree status scoped to the selected project.
  expect(work.querySelector(".tile")).toBeNull();
  expect(document.querySelector('[data-region="statusbar"]')?.textContent).not.toContain(
    "41 knowledge",
  );
});

test("a main-checkout chat's Overview tab keeps its tiles and the status bar leaves the counts to them", async () => {
  const { rest } = mount();
  await railsRead(rest);
  await openChat(MAIN_SESSION);
  const work = await railTab("Overview");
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
  expect(within(work).getByText("viki/fix-login from main", { exact: false })).toBeTruthy();
  expect(work.querySelector(".work-arrows")?.textContent).toBe("↑3 ↓1");
});

test("Open card for a card of another vault says so beside the chat", async () => {
  mount({
    pull: pullJson(HEAD, { state: "CLOSED" }),
    worktrees: [
      {
        ...worktree,
        bot_copy: { kind: "task", bot_name: "Planner", title: null, released: false },
        card: { vault_id: SECOND_ID, ref: "kanban/fix-login.md" },
      },
    ],
    over: { syncApi: syncApi(healthRow({ base_ahead: 1 })) },
  });
  await settled();
  const icon = (name: string) =>
    within(screen.getByRole("navigation", { name: "Destinations" })).getByRole("button", { name });
  // The Projects page is what reads a project's git health and pull requests.
  await click(icon("Projects"));
  await settled();
  await click(icon("Chat"));
  await openChat(TREE_SESSION);
  const work = await railTab("Work");
  const words = t("kanban.open_card.other_vault");
  expect(screen.queryByText(words)).toBeNull();
  await click(within(work).getByRole("button", { name: "Open card" }));
  expect(screen.getByText(words)).toBeTruthy();
});

test("a worktree chat draws no vault 'uncommitted' line above its card; a main-checkout chat keeps it in Overview", async () => {
  const { rest } = mount();
  await railsRead(rest);
  await openChat(TREE_SESSION);
  const tree = await railTab("Work");
  expect(tree.querySelector(".rail-uncommitted")).toBeNull();
  await openChat(MAIN_SESSION);
  expect(tree.querySelector(".rail-uncommitted")).toBeNull();
  const main = await railTab("Overview");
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

test.each(["claude", "codex"] as const)(
  "%s main checkout reads its own branch, changes and PR separately from the tree",
  async (provider) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const { pulls, review, socket } = mount({ provider });
    await settled();
    await openChat(MAIN_SESSION);
    const work = await railTab("Work");
    expect(pulls.api.project).not.toHaveBeenCalled();
    await reply(socket, MAIN_SESSION, "t1");
    expect(pulls.api.project).not.toHaveBeenCalled();
    expect(review).toHaveBeenCalledTimes(2);
    expect(review).toHaveBeenLastCalledWith(CODE_ID, null, expect.any(AbortSignal));
    expect(pulls.api.status).toHaveBeenCalledTimes(2);
    expect(pulls.api.status).toHaveBeenLastCalledWith(CODE_ID, null, expect.any(AbortSignal));
    expect(work.textContent).toContain("Branch · main");
    expect(work.textContent).toContain("Open on GitHub");
    expect(within(work).getByTitle("Open file and diff").textContent).toContain("auth.ts");
    expect(within(work).queryByRole("button", { name: "Commits" })).toBeNull();
    // The tree has no timer of its own in a main checkout.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    await settled();
    expect(pulls.api.project).not.toHaveBeenCalled();
    expect(pulls.api.status).toHaveBeenCalledTimes(3);
  },
);

test.each(["claude", "codex"] as const)(
  "%s protected vault inspects a shared project or worktree without moving the chat",
  async (provider) => {
    const { pulls, review, socket, rest } = mount({
      provider,
      over: { shell: shellApi("ordinary", true) },
      sessions: [sessionRow({ session_id: VAULT_SESSION, title: "Vault", provider })],
    });
    await railsRead(rest);
    await openChat(VAULT_SESSION);
    const work = await railTab("Overview");
    const picker = within(work).getByRole("combobox", { name: "Project and checkout" });
    expect(pulls.api.status).toHaveBeenCalledTimes(1);
    expect(pulls.api.status).toHaveBeenLastCalledWith(CODE_ID, null, expect.any(AbortSignal));
    expect(work.textContent).toContain("Branch · main");
    expect(work.textContent).toContain("Shared projects");
    fireEvent.change(picker, { target: { value: SECOND_ID } });
    await settled();
    expect(review).toHaveBeenLastCalledWith(SECOND_ID, null, expect.any(AbortSignal));
    expect(pulls.api.status).toHaveBeenLastCalledWith(SECOND_ID, null, expect.any(AbortSignal));
    expect(work.textContent).toContain("Branch · docs-main");
    fireEvent.change(picker, { target: { value: `${CODE_ID}/${WORKTREE_ID}` } });
    await settled();
    expect(review).toHaveBeenLastCalledWith(CODE_ID, WORKTREE_ID, expect.any(AbortSignal), {
      range: "base",
    });
    expect(work.textContent).not.toContain("docs-main");
    expect(within(work).getByRole("button", { name: "Commits" })).toBeTruthy();
    expect(work.textContent).toContain("Open on GitHub");
    expect(socket.sent.filter((m) => m.type === "session.open")).toHaveLength(1);
    expect(socket.sent.some((m) => m.type === "session.set_mode")).toBe(false);
    await openChat(MAIN_SESSION);
    const main = await railTab("Overview");
    expect(within(main).queryByRole("combobox", { name: "Project and checkout" })).toBeNull();
    expect(review).toHaveBeenLastCalledWith(CODE_ID, null, expect.any(AbortSignal));
  },
);

test.each(["ready", "creating"] as const)(
  "a vault owner's %s CLI checkout never hides other shared projects",
  async (state) => {
    const shell = shellApi("ordinary", true);
    const ownerId = "44444444-4444-4444-8444-444444444444";
    const owner = workspaceFixture({
      workspace_id: ownerId,
      kind: "code",
      name: "independent",
      root: "C:/code/independent",
      root_physical_id: "34:56",
      policy: "ordinary",
    });
    shell.data.workspaces.workspaces.push(owner);
    const tree: WorktreeJson = {
      ...worktree,
      workspace_id: ownerId,
      origin: "cli",
      owner_session: VAULT_SESSION,
      state,
    };
    const { viki, review, rest } = mount({
      provider: "codex",
      over: { shell },
      sessions: [sessionRow({ session_id: VAULT_SESSION, title: "Vault", provider: "codex" })],
      seeded: [],
      worktrees: [tree, { ...darkMode, workspace_id: ownerId }],
    });
    await railsRead(rest);
    await openChat(VAULT_SESSION);
    const work = await railTab("Overview");
    const picker = () =>
      within(work).getByRole<HTMLSelectElement>("combobox", {
        name: "Project and checkout",
      });
    const options = () => Array.from(picker().options, (option) => option.value);
    const ownedKey = `${ownerId}/${WORKTREE_ID}`;
    if (state === "ready") {
      // Ownership enables exactly one checkout. Neither the main nor its sibling is shared.
      expect(options()).toEqual([ownedKey, CODE_ID, SECOND_ID]);
      expect(picker().value).toBe(ownedKey);
      expect(review).toHaveBeenLastCalledWith(ownerId, WORKTREE_ID, expect.any(AbortSignal), {
        range: "base",
      });
      owner.policy = "existing_readonly";
      await act(async () => {
        viki.store.setStatus("reconnecting");
        viki.store.setStatus("open");
      });
      await settled();
    }
    expect(options()).toEqual([CODE_ID, SECOND_ID]);
    expect(picker().value).toBe(CODE_ID);
    expect(review).toHaveBeenLastCalledWith(CODE_ID, null, expect.any(AbortSignal));
    expect(work.textContent).not.toContain("independent");
    fireEvent.change(picker(), { target: { value: SECOND_ID } });
    await settled();
    expect(review).toHaveBeenLastCalledWith(SECOND_ID, null, expect.any(AbortSignal));
  },
);

function draftApp(provider: "claude" | "codex", shared: boolean, policy: PolicyKind = "ordinary") {
  const shell = shellApi(policy, shared);
  shell.data.capabilities.features = { codex: true };
  shell.data.settings.effective = {
    ...shell.data.settings.effective,
    "chat.default_agent": provider,
  };
  return mount({
    over: {
      shell,
      organization: { list: async () => [], patch: vi.fn(), remove: vi.fn() },
      codexProviderApi: {
        status: async () => ({ state: "ready", models: [], login_pending: false }),
        limits: async () => ({ five_hour_limit: null, weekly_limit: null }),
        startLogin: vi.fn(),
        cancelLogin: vi.fn(),
      },
    },
  });
}

test.each(["claude", "codex"] as const)(
  "%s initial vault draft can inspect its shared projects without opening a provider session",
  async (provider) => {
    const { rest, review, socket, pulls } = draftApp(provider, true);
    await railsRead(rest);
    expect(
      screen.getByRole("button", {
        name: provider === "codex" ? "Agent: Codex" : "Agent: Claude Code",
      }),
    ).toBeTruthy();
    expect(pulls.api.status).not.toHaveBeenCalled();
    expect(review).not.toHaveBeenCalled();
    const work = await railTab("Overview");
    expect(within(work).getByRole("combobox", { name: "Project and checkout" })).toBeTruthy();
    expect(review).toHaveBeenCalledWith(CODE_ID, null, expect.any(AbortSignal));
    expect(pulls.api.status).toHaveBeenCalledWith(CODE_ID, null, expect.any(AbortSignal));
    expect(socket.sent.some((m) => m.type === "session.open")).toBe(false);
  },
);

test.each([false, true])(
  "an initial draft never substitutes an unrelated or untrusted project (stale sharing %s)",
  async (shared) => {
    const { rest, review, pulls } = draftApp(
      "codex",
      shared,
      shared ? "existing_readonly" : "ordinary",
    );
    await railsRead(rest);
    const work = await railTab("Overview");
    expect(within(work).queryByRole("combobox")).toBeNull();
    expect(work.textContent).not.toContain("Shared projects");
    expect(review).not.toHaveBeenCalled();
    expect(pulls.api.project).not.toHaveBeenCalled();
    expect(pulls.api.status).not.toHaveBeenCalled();
  },
);

test.each(["claude", "codex"] as const)(
  "%s draft shows a registered worktree before any provider session opens",
  async (provider) => {
    const { rest, review, socket } = draftApp(provider, false);
    await railsRead(rest);
    const row = document.querySelector(`.sess[data-session-id="${TREE_SESSION}"]`) as HTMLElement;
    await click(within(row).getByRole("button", { name: "Session menu" }));
    await click(screen.getByRole("menuitem", { name: "New chat in this worktree" }));
    expect(
      screen.getByRole("button", {
        name: provider === "codex" ? "Agent: Codex" : "Agent: Claude Code",
      }),
    ).toBeTruthy();
    const work = await railTab("Work");
    expect(within(work).getByRole("region", { name: "fix-login" })).toBeTruthy();
    expect(within(work).getByText("auth.ts")).toBeTruthy();
    expect(work.textContent).toContain("Open on GitHub");
    expect(review).toHaveBeenLastCalledWith(CODE_ID, WORKTREE_ID, expect.any(AbortSignal), {
      range: "base",
    });
    expect(socket.sent.some((m) => m.type === "session.open")).toBe(false);
  },
);

test("a late pull result from the old shared project cannot replace the selected one or redirect its file diff", async () => {
  const file = vi.fn(pending);
  const diff = vi.fn(pending);
  const pulls = fakePullsApi(WORKTREE_ID, pullJson(HEAD, { title: "Current docs PR" }));
  let finish = () => {};
  pulls.api.status.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () =>
          resolve({
            pull: pullJson(HEAD, { title: "Previous project PR" }),
            others: [],
            head_matches: true,
          });
      }),
  );
  const { rest } = mount({
    over: {
      shell: shellApi("ordinary", true),
      pullsApi: pulls.api,
      codeApi: {
        file,
        diff,
        changes: pending,
        tree: pending,
        save: pending,
        search: pending,
      },
    },
    sessions: [sessionRow({ session_id: VAULT_SESSION, title: "Vault", provider: "codex" })],
  });
  await railsRead(rest);
  await openChat(VAULT_SESSION);
  const work = await railTab("Overview");
  fireEvent.change(within(work).getByRole("combobox", { name: "Project and checkout" }), {
    target: { value: SECOND_ID },
  });
  await settled();
  await act(async () => finish());
  expect(work.textContent).toContain("Current docs PR");
  expect(work.textContent).not.toContain("Previous project PR");
  await click(within(work).getByTitle("Open file and diff"));
  expect(file).toHaveBeenCalledWith(SECOND_ID, "src/auth.ts", expect.any(AbortSignal));
  expect(diff).toHaveBeenCalledWith(SECOND_ID, "src/auth.ts", expect.any(AbortSignal));
});

test("the Work panel does not inspect shared projects until the chat root is known", async () => {
  const roots = rootsApi();
  roots.roots = async () => ({ roots: [], truncated: true });
  const { rest, pulls, review } = mount({
    over: { shell: shellApi("ordinary", true), rootsApi: roots },
    sessions: [sessionRow({ session_id: VAULT_SESSION, title: "Vault", provider: "codex" })],
  });
  await railsRead(rest);
  await openChat(VAULT_SESSION);
  const work = await railTab("Work");
  expect(within(work).queryByRole("combobox")).toBeNull();
  expect(pulls.api.status).not.toHaveBeenCalled();
  expect(pulls.api.project).not.toHaveBeenCalled();
  expect(review).not.toHaveBeenCalled();
});

test("a main-checkout chat's tree shows the worktree's pull request facts once they are read", async () => {
  const { rest } = mount();
  await railsRead(rest);
  await openChat(MAIN_SESSION);
  const work = await railTab("Overview");
  expect(treeRow(work, "fix-login").textContent).toContain("#41");
});

test("the tree asks for the project's git when Overview shows and after a reply, never inside the store's gap", async () => {
  const clock = frozenClock();
  const sync = syncApi(healthRow());
  const health = vi.mocked(sync.health);
  const { pulls, socket } = mount({ over: { syncApi: sync } });
  await settled();
  await openChat(MAIN_SESSION);
  expect(health).not.toHaveBeenCalled();

  await railTab("Overview");
  expect(health).toHaveBeenCalledTimes(1);
  expect(health).toHaveBeenLastCalledWith(CODE_ID, null, expect.any(AbortSignal));
  expect(pulls.api.project).toHaveBeenCalledTimes(1);

  // A reply within 10 s of the last read asks again: the pull request reads, git waits.
  await reply(socket, MAIN_SESSION, "t1");
  expect(health).toHaveBeenCalledTimes(1);
  expect(pulls.api.project).toHaveBeenCalledTimes(2);

  clock.passGap();
  await reply(socket, MAIN_SESSION, "t2");
  expect(health).toHaveBeenCalledTimes(2);
  expect(pulls.api.project).toHaveBeenCalledTimes(3);
});

test("a chat switch with Work shown asks for the project's git once more", async () => {
  const clock = frozenClock();
  const sync = syncApi(healthRow());
  const health = vi.mocked(sync.health);
  mount({ over: { syncApi: sync } });
  await settled();
  await openChat(MAIN_SESSION);
  await railTab("Work");
  expect(health).toHaveBeenCalledTimes(1);
  clock.passGap();
  await openChat(TREE_SESSION);
  expect(health).toHaveBeenCalledTimes(2);
});

test("a worktree chat asks for the project's git on showing Work and leaves its pull request reads to the card", async () => {
  frozenClock();
  const sync = syncApi(healthRow());
  const health = vi.mocked(sync.health);
  const { pulls } = mount({ over: { syncApi: sync } });
  await settled();
  await openChat(TREE_SESSION);
  expect(health).not.toHaveBeenCalled();
  await railTab("Work");
  expect(health).toHaveBeenCalledTimes(1);
  expect(pulls.api.project).toHaveBeenCalledTimes(1);
});

test("no git or pull request read while Home is selected in a main-checkout chat", async () => {
  const clock = frozenClock();
  const sync = syncApi(healthRow());
  const health = vi.mocked(sync.health);
  const { pulls, socket } = mount({ over: { syncApi: sync } });
  await settled();
  await openChat(MAIN_SESSION);
  clock.passGap();
  await reply(socket, MAIN_SESSION, "t1");
  expect(health).not.toHaveBeenCalled();
  expect(pulls.api.project).not.toHaveBeenCalled();
});

test("no git or pull request read for a vault chat's Work tab", async () => {
  const clock = frozenClock();
  const sync = syncApi(healthRow());
  const health = vi.mocked(sync.health);
  const { pulls, socket } = mount({
    over: { syncApi: sync },
    sessions: [sessionRow({ session_id: VAULT_SESSION, title: "Vault" })],
  });
  await settled();
  await openChat(VAULT_SESSION);
  await railTab("Work");
  clock.passGap();
  await reply(socket, VAULT_SESSION, "t1");
  expect(health).not.toHaveBeenCalled();
  expect(pulls.api.project).not.toHaveBeenCalled();
});

test("a main-checkout chat in a project that is not trusted reads no pull request and no git, and the tree says to trust it", async () => {
  const clock = frozenClock();
  const sync = syncApi(healthRow());
  const health = vi.mocked(sync.health);
  const { pulls, review, socket } = mount({ over: { syncApi: sync }, policy: "existing_readonly" });
  await settled();
  await openChat(MAIN_SESSION);
  const work = await railTab("Overview");
  expect(health).not.toHaveBeenCalled();
  expect(pulls.api.project).not.toHaveBeenCalled();
  expect(within(work).getByText("Trust this project to work in it.")).toBeTruthy();

  clock.passGap();
  await reply(socket, MAIN_SESSION, "t1");
  expect(health).not.toHaveBeenCalled();
  expect(pulls.api.project).not.toHaveBeenCalled();
  expect(review).not.toHaveBeenCalled();
});

test("with the sidebar closed in a narrow window the tree reads nothing, and showing it reads once", async () => {
  const clock = frozenClock();
  const viewport = stubViewport(1400);
  const sync = syncApi(healthRow());
  const health = vi.mocked(sync.health);
  const { pulls, socket } = mount({ over: { syncApi: sync } });
  await settled();
  await openChat(MAIN_SESSION);
  await railTab("Overview");
  expect(health).toHaveBeenCalledTimes(1);
  expect(pulls.api.project).toHaveBeenCalledTimes(1);

  viewport.resizeTo(1000);
  await settled();
  expect(tablist()).toBeNull();
  clock.passGap();
  await reply(socket, MAIN_SESSION, "t1");
  expect(health).toHaveBeenCalledTimes(1);
  expect(pulls.api.project).toHaveBeenCalledTimes(1);

  viewport.resizeTo(1400);
  await settled();
  expect(health).toHaveBeenCalledTimes(2);
  expect(pulls.api.project).toHaveBeenCalledTimes(2);
});

test("with the document hidden the tree reads nothing, and showing it again reads once", async () => {
  const clock = frozenClock();
  const sync = syncApi(healthRow());
  const health = vi.mocked(sync.health);
  const { pulls, socket } = mount({ over: { syncApi: sync } });
  await settled();
  await openChat(MAIN_SESSION);
  await railTab("Overview");
  expect(health).toHaveBeenCalledTimes(1);
  expect(pulls.api.project).toHaveBeenCalledTimes(1);

  setVisibility("hidden");
  await settled();
  clock.passGap();
  await reply(socket, MAIN_SESSION, "t1");
  expect(health).toHaveBeenCalledTimes(1);
  expect(pulls.api.project).toHaveBeenCalledTimes(1);

  setVisibility("visible");
  await settled();
  expect(health).toHaveBeenCalledTimes(2);
  expect(pulls.api.project).toHaveBeenCalledTimes(2);
});

test("with the docked sidebar collapsed by its separator the tree reads nothing, and expanding it reads once", async () => {
  const clock = frozenClock();
  const sync = syncApi(healthRow());
  const health = vi.mocked(sync.health);
  const { pulls, socket } = mount({ over: { syncApi: sync } });
  await settled();
  await openChat(MAIN_SESSION);
  await railTab("Overview");
  expect(health).toHaveBeenCalledTimes(1);

  const separator = screen.getByRole("separator", { name: "Resize right rail" });
  await act(async () => {
    fireEvent.keyDown(separator, { key: "Enter" });
  });
  await settled();
  clock.passGap();
  await reply(socket, MAIN_SESSION, "t1");
  expect(health).toHaveBeenCalledTimes(1);
  expect(pulls.api.project).toHaveBeenCalledTimes(1);

  await act(async () => {
    fireEvent.keyDown(separator, { key: "Enter" });
  });
  await settled();
  expect(health).toHaveBeenCalledTimes(2);
  expect(pulls.api.project).toHaveBeenCalledTimes(2);
});

test("Retry on the tree reads the project's git again after a failed read", async () => {
  const sync = syncApi(healthRow());
  const health = vi.mocked(sync.health);
  health.mockRejectedValueOnce(new Error("git unreachable"));
  mount({ over: { syncApi: sync } });
  await settled();
  await openChat(MAIN_SESSION);
  const work = await railTab("Overview");
  expect(health).toHaveBeenCalledTimes(1);
  expect(within(work).getByText(/Git status unknown\./)).toBeTruthy();

  // Retry ignores the store's gap: it is a forced read.
  await click(within(work).getByRole("button", { name: "Retry" }));
  expect(health).toHaveBeenCalledTimes(2);
  expect(within(work).queryByText(/Git status unknown\./)).toBeNull();
  expect(within(work).getByText("main checkout · clean")).toBeTruthy();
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
