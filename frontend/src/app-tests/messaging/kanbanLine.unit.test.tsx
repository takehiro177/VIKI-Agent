/**
 * The Kanban card line as App wires it from main.tsx's clients (AC-14): Start claims the run on
 * the server, then opens the Engineer's task thread under exactly the claimed session id; Publish
 * reads the card copy's health once, confirms, and sends exactly the values it read; Approve,
 * after the undo window, releases the card's worktree; a card copy's Open card goes to Kanban;
 * and the check launcher words an `ungranted` refusal under the card.
 */
// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { createHash } from "node:crypto";
// @ts-expect-error see above
import { readFileSync } from "node:fs";
// @ts-expect-error see above
import { fileURLToPath } from "node:url";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION } from "../../accept/m3b/fakes";
import { type CardLineApi, CardLineApiError } from "../../clients/code/cardLineApi";
import type { CodeApi } from "../../clients/code/codeApi";
import { type RootsApi, RootsApiError, type WorktreeJson } from "../../clients/code/rootsApi";
import type { HealthJson, HealthWorktreeJson, SyncApi } from "../../clients/code/syncApi";
import {
  type BotCardRun,
  type BotRow,
  type BotsApi,
  BotsApiError,
} from "../../clients/messaging/botsApi";
import { blankProfileDocument, type ProfileApi } from "../../clients/profiles/profileApi";
import {
  type ProfileLaunchApi,
  ProfileLaunchApiError,
} from "../../clients/profiles/profileLaunchApi";
import { TEAM } from "../../components/Bots/team";
import { UNDO_MS } from "../../components/Kanban/useCardAnswer";
import { t } from "../../i18n/t";
import { resetRoots } from "../../state/sessionRoots";
import type { VaultApi } from "../../state/vaultApi";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import { fakePullsApi } from "../projects/testProjects";

const CODE_ID = "55555555-5555-4555-8555-555555555555";
const WORKTREE_ID = "77777777-7777-4777-8777-777777777777";
const ENGINEER = "00000000-0000-4000-8000-0000000000e1";
const CHECKER = "00000000-0000-4000-8000-0000000000c1";
const RUN_ID = "00000000-0000-4000-8000-0000000000f1";
const AT = "2026-12-05T00:00:00Z";
const TODO_REF = "kanban/start-me.md";
const REVIEW_REF = "kanban/fix-login.md";
const BRANCH = "viki/bot-20261205-a1b2c3";
const HEAD = "c".repeat(40);
const BASE_OID = "b".repeat(40);
const LINE = "- 2026-12-05 · engineer · review · this card · ready for review · none";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
const seatProfile = (seat: string) => TEAM.find((s) => s.seat === seat)?.profileId ?? "";

beforeEach(() => {
  window.sessionStorage.clear();
  resetRoots();
});
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  resetRoots();
});

const pending = () => new Promise<never>(() => {});

function seatBot(botId: string, seat: string, name: string, over: Partial<BotRow> = {}): BotRow {
  const identity = blankProfileDocument().identity;
  identity.name = name;
  return {
    bot_id: botId,
    profile_id: seatProfile(seat),
    workspace_id: FAKE_WORKSPACE_ID,
    chat_session_id: `${botId.slice(0, -2)}55`,
    state_revision: 1,
    created_at: AT,
    updated_at: AT,
    profile: { revision: 1, archived: false, identity },
    workspace: { name: "My notes", policy: "ordinary", active: true },
    chat: { profile_revision: 1, started: false, archived: false },
    routine_ids: [],
    delivery: { enabled: false, available: false, reason: "not_connected" },
    latest_delivery: null,
    ...over,
  } as BotRow;
}

const engineer = seatBot(ENGINEER, "engineer", "Engineer", {
  code_folder: { workspace_id: CODE_ID, name: "app", slug: "app" },
  card_runs: [],
} as Partial<BotRow>);

/** A Checker whose check of the review card's current Handoff passed (or none, for `[]`). */
function checker(runs?: BotCardRun[]): BotRow {
  return seatBot(CHECKER, "checker", "Checker", {
    card_runs: runs ?? [
      {
        ref: REVIEW_REF,
        kind: "check",
        review_key: sha(LINE),
        fixes: 0,
        state: "ended",
        started_at: "2026-12-05T10:00:00.000Z",
        ended_at: "2026-12-05T10:05:00.000Z",
      },
    ],
  } as Partial<BotRow>);
}

function botsApi(bots: BotRow[]) {
  return {
    groups: vi.fn(),
    removeGroup: vi.fn().mockResolvedValue(undefined),
    threads: vi.fn().mockResolvedValue({ bot_id: ENGINEER, threads: [], has_more: false }),
    list: vi.fn().mockResolvedValue({
      bots,
      scheduler: { state: "running", attended: true, paused: false },
    }),
    get: vi.fn(async (id: string) => ({
      bot: bots.find((row) => row.bot_id === id) as BotRow,
      chat_status: "idle",
    })),
    create: vi.fn(),
    chat: vi.fn(),
    newChat: vi.fn(),
    setDelivery: vi.fn(),
    remove: vi.fn(),
    reset: vi.fn(),
    cardRun: vi.fn(),
  } as unknown as BotsApi & {
    get: ReturnType<typeof vi.fn>;
    cardRun: ReturnType<typeof vi.fn>;
  };
}

const codeApi: CodeApi = {
  tree: pending,
  file: pending,
  search: pending,
  changes: pending,
  diff: pending,
  save: pending,
};

const profileApi: ProfileApi = {
  list: async () => [],
  get: pending,
  create: pending,
  revise: pending,
  archive: pending,
  duplicate: pending,
  compare: pending,
};

function launchApi() {
  return {
    capabilities: vi.fn(),
    models: vi.fn(),
    // The thread's start stops here: what it was asked with is the proof.
    prepare: vi.fn(async () => {
      throw new ProfileLaunchApiError(409, "conflict");
    }),
    inspect: async () => {
      throw new ProfileLaunchApiError(404, "not_found");
    },
  } as unknown as ProfileLaunchApi & { prepare: ReturnType<typeof vi.fn> };
}

const reviewSource = (check: string) =>
  "---\ntype: card\nstatus: review\nmodified: 2026-12-05\n---\n\n" +
  "## Summary\nWhat: Fix the login.\n\n" +
  `## Check\n${check}\n` +
  `## Handoff\n${LINE}\n`;
const todoSource =
  "---\ntype: card\nstatus: todo\nmodified: 2026-12-05\n---\n\n## Summary\nWhat: Start me.\n";

const blockedSource =
  "---\ntype: card\nstatus: blocked\nmodified: 2026-12-05\n---\n\n## Summary\nWhat: Start me.\n\n" +
  "## Needs you\nPick one?\n- A. Ship now\n- B. Wait\n";

/** A todo (or blocked) code card and a review code card, both owned by the Engineer, project
 * `app`. */
function vaultApi(
  check = "Verdict: PASS\n",
  todoStatus: "todo" | "blocked" = "todo",
  moreTodo: readonly string[] = [],
) {
  const saveNote = vi.fn(async () => ({
    operation_id: "op-1",
    status: "saved",
    cleanup_pending: false,
  }));
  const titles: Record<string, [string, string]> = {
    [TODO_REF]: ["Start me", todoStatus],
    [REVIEW_REF]: ["Fix login", "review"],
    ...Object.fromEntries(
      moreTodo.map((ref) => [ref, [`Todo ${ref}`, "todo"] as [string, string]]),
    ),
  };
  const api = {
    entries: vi.fn().mockResolvedValue({
      entries: Object.keys(titles).map((ref) => ({
        ref,
        modified: Date.parse("2026-12-05T10:00:00.000Z") / 1000,
      })),
      partial: false,
      partial_reasons: [],
      omitted: 0,
    }),
    metadata: vi.fn().mockImplementation(async (_id: string, refs: string[]) => ({
      items: refs.map((ref) => ({
        ref,
        state: "ready",
        reason: null,
        read_bytes: 1,
        display_metadata: {
          state: "ready",
          frontmatter_state: "ready",
          heading_state: "absent",
          display_title: titles[ref]?.[0] ?? ref,
          title_source: "title",
          tags: ["owner/engineer", "project/app"],
          type: "card",
          status: titles[ref]?.[1] ?? "todo",
        },
      })),
      partial: false,
      partial_reasons: [],
      read_bytes: refs.length,
      omitted: 0,
    })),
    note: vi.fn(async (_id: string, ref: string) => ({
      note: {
        source:
          ref === REVIEW_REF
            ? reviewSource(check)
            : todoStatus === "blocked"
              ? blockedSource
              : todoSource,
        sha256: "a".repeat(64),
      },
    })),
    saveNote,
    backlinks: vi.fn(pending),
    history: vi.fn(pending),
    bookmarks: vi.fn().mockResolvedValue({ bookmarks: [] }),
    recovery: async () => [],
  };
  return api as unknown as VaultApi & { saveNote: typeof saveNote };
}

/** The review card's Bot copy: a card link and a Bot copy row, so Projects calls it a card copy. */
const cardCopy: WorktreeJson = {
  worktree_id: WORKTREE_ID,
  workspace_id: CODE_ID,
  branch: BRANCH,
  base_oid: BASE_OID,
  path: "C:/home/me/work/bots/fix-login",
  state: "ready",
  created_at: AT,
  updated_at: AT,
  origin: "bot",
  name: "fix-login",
  purpose: "",
  pinned: false,
  card: { vault_id: FAKE_WORKSPACE_ID, ref: REVIEW_REF },
  bot_copy: { kind: "task", bot_name: "Engineer", title: null, released: false },
};

const rootsApi: RootsApi = {
  roots: async () => ({ roots: [], truncated: false }),
  worktrees: async () => ({ worktrees: [cardCopy], truncated: false }),
  record: vi.fn() as RootsApi["record"],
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

const healthRow: HealthWorktreeJson = {
  worktree_id: WORKTREE_ID,
  branch: BRANCH,
  head_oid: HEAD,
  changes: 0,
  truncated: false,
  conflicts: 0,
  operation: null,
  base_ahead: 1,
  base_behind: 0,
  remote: { name: "origin", state: "ready", ahead: 0, behind: 0 },
};

function syncApi() {
  return {
    health: vi.fn(
      async (workspaceId: string, worktreeId?: string | null): Promise<HealthJson> => ({
        workspace_id: workspaceId,
        base: { name: "origin/main", oid: BASE_OID, remote: "origin" },
        main: worktreeId ? null : { branch: "main", changes: 0, truncated: false },
        worktrees: workspaceId === CODE_ID ? [healthRow] : [],
      }),
    ),
    fetch: vi.fn(),
    update: vi.fn(),
    abort: vi.fn(),
  } satisfies SyncApi;
}

function cardLineApi() {
  return {
    start: vi.fn<CardLineApi["start"]>(async () => ({
      run_id: RUN_ID,
      worktree_id: WORKTREE_ID,
      branch: BRANCH,
      made: true,
    })),
    publish: vi.fn<CardLineApi["publish"]>(async () => ({
      outcome: "published" as const,
      pushed_oid: HEAD,
      number: 41,
      url: "https://github.com/o/r/pull/41",
    })),
    release: vi.fn<CardLineApi["release"]>(async () => ({ released: [WORKTREE_ID] })),
  } satisfies CardLineApi;
}

function shellApi(auto: readonly string[] = []) {
  const vault = workspaceFixture({ root_physical_id: "1:2" });
  const code = workspaceFixture({
    workspace_id: CODE_ID,
    kind: "code",
    name: "app",
    root: "C:/code/app",
    root_physical_id: "12:34",
  });
  const fixture = settingsFixture({ "onboarding.completed": true });
  return fakeShellApi({
    settings: {
      ...fixture,
      effective: {
        ...fixture.effective,
        "bots.max_tasks": 3,
        ...(auto.length > 0 ? { "bots.auto_projects": JSON.stringify(auto) } : {}),
      },
    },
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

function mount(
  options: {
    bots?: BotRow[];
    check?: string;
    todoStatus?: "todo" | "blocked";
    auto?: readonly string[];
    moreTodo?: readonly string[];
    over?: Partial<AppProps>;
  } = {},
) {
  const { viki, socket } = fakeViki();
  const bots = botsApi(options.bots ?? [engineer, checker()]);
  const launch = launchApi();
  const vault = vaultApi(options.check, options.todoStatus, options.moreTodo);
  const sync = syncApi();
  const line = cardLineApi();
  render(
    <App
      viki={viki}
      rest={fakeRest({ sessions: [] })}
      durable={fakeDurable()}
      shell={shellApi(options.auto)}
      codeApi={codeApi}
      rootsApi={rootsApi}
      syncApi={sync}
      pullsApi={fakePullsApi(WORKTREE_ID, null).api}
      botsApi={bots}
      profileApi={profileApi}
      profileLaunchApi={launch}
      vaultApi={vault}
      cardLineApi={line}
      {...options.over}
    />,
  );
  act(() => socket.open());
  return { bots, launch, vault, sync, line, socket };
}

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}
async function click(element: Element) {
  await act(async () => {
    fireEvent.click(element);
  });
  await settled();
}
const icons = () => within(screen.getByRole("navigation", { name: "Destinations" }));
async function openKanban(): Promise<void> {
  await settled();
  await click(icons().getByRole("button", { name: /^Kanban/ }));
  await settled();
}
const tileOf = (ref: string) => {
  const small = screen.getAllByText(ref).find((node) => node.closest(".kanban-card-ref"));
  return within(small?.closest("li") as HTMLElement);
};

test("AC-14: main.tsx makes the card-line client once and hands it to App", () => {
  // `here` stays a variable: Vite rewrites `new URL(literal, import.meta.url)` written inline.
  const here = import.meta.url;
  const source: string = readFileSync(fileURLToPath(new URL("../../main.tsx", here)), "utf-8");
  expect(source.match(/createCardLineApi\(token, fetch\)/g)).toHaveLength(1);
  expect(source).toContain("cardLineApi={cardLineApi}");
});

test("AC-14: Start claims the run on the server, then opens the thread with the claimed session id", async () => {
  const { line, launch } = mount();
  await openKanban();
  const start = await waitFor(() => tileOf(TODO_REF).getByRole("button", { name: "Start" }));
  await click(start);
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));

  expect(line.start).toHaveBeenCalledTimes(1);
  const [vaultId, body] = line.start.mock.calls[0] ?? [];
  expect(vaultId).toBe(FAKE_WORKSPACE_ID);
  expect(body).toEqual({ ref: TODO_REF, bot_id: ENGINEER, session_id: expect.any(String) });
  // The thread opens under exactly the claimed id, for the Engineer, after the claim.
  const prepared = launch.prepare.mock.calls[0] ?? [];
  expect(prepared[0]).toBe(seatProfile("engineer"));
  expect(prepared[2]).toBe(body?.session_id);
  expect(prepared[6]).toBe(ENGINEER);
  expect(line.start.mock.invocationCallOrder[0]).toBeLessThan(
    launch.prepare.mock.invocationCallOrder[0] ?? 0,
  );
}, 30_000);

test("AC-14: Publish reads the copy's health once, confirms, and sends exactly the read values", async () => {
  const { line, sync } = mount();
  await openKanban();
  const worktreeReads = () =>
    sync.health.mock.calls.filter((call) => call[1] === WORKTREE_ID).length;
  const publish = await waitFor(() => tileOf(REVIEW_REF).getByRole("button", { name: "Publish" }));
  expect(worktreeReads()).toBe(0);
  await click(publish);

  const confirm = await screen.findByRole("alertdialog");
  expect(worktreeReads()).toBe(1);
  expect(confirm.textContent).toContain(
    `Push ${BRANCH} and open a draft pull request into main on GitHub, titled "Fix login", at commit ${HEAD.slice(0, 12)}?`,
  );
  expect(line.publish).not.toHaveBeenCalled();
  await click(within(confirm).getByRole("button", { name: "Publish" }));

  expect(line.publish).toHaveBeenCalledTimes(1);
  expect(line.publish.mock.calls[0]?.[0]).toBe(FAKE_WORKSPACE_ID);
  expect(line.publish.mock.calls[0]?.[1]).toEqual({
    ref: REVIEW_REF,
    worktree_id: WORKTREE_ID,
    policy_revision: 1,
    root_physical_id: "12:34",
    branch: BRANCH,
    base: "main",
    head_oid: HEAD,
    title: "Fix login",
  });
  expect(worktreeReads()).toBe(1);
}, 30_000);

test("AC-14: Approve, after the undo window, releases the card's worktree", async () => {
  const { line, vault } = mount();
  await openKanban();
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const approve = await screen.findByRole("button", { name: t("kanban.needs.approve") });
  await click(approve);
  await waitFor(() => expect(vault.saveNote).toHaveBeenCalledTimes(1));
  const undo = await waitFor(() => {
    const call = timeouts.mock.calls.find((args) => args[1] === UNDO_MS);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  expect(line.release).not.toHaveBeenCalled();

  await act(async () => undo());
  await settled();

  expect(line.release).toHaveBeenCalledTimes(1);
  expect(line.release).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, { ref: REVIEW_REF });
}, 30_000);

test("AC-14: a card copy's Open card on the Projects tree opens Kanban with that card", async () => {
  mount();
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await settled();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  const openCard = await waitFor(() => within(tree).getByRole("button", { name: "Open card" }));
  await click(openCard);

  expect(
    icons()
      .getByRole("button", { name: /^Kanban/ })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(await waitFor(() => tileOf(REVIEW_REF).getByRole("button", { name: "Publish" }))).toBe(
    tileOf(REVIEW_REF).getByRole("button", { name: "Publish" }),
  );
}, 30_000);

test("the check launcher words an ungranted refusal under the card", async () => {
  const { bots } = mount({ bots: [engineer, checker([])], check: "" });
  bots.cardRun.mockRejectedValue(new BotsApiError(409, "ungranted"));
  await openKanban();
  await waitFor(() => expect(bots.cardRun).toHaveBeenCalled());
  expect(bots.cardRun.mock.calls[0]?.[1]).toEqual(
    expect.objectContaining({ ref: REVIEW_REF, kind: "check" }),
  );
  expect(
    await waitFor(() => tileOf(REVIEW_REF).getByText(t("kanban.check.ungranted"))),
  ).toBeTruthy();
}, 30_000);

test("a project switched to Bots work on their own starts its todo card once, with auto and a kept session id on busy", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line, launch } = mount({ auto: [CODE_ID] });
  line.start.mockRejectedValueOnce(new CardLineApiError("auto_full"));
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  expect(line.start.mock.calls[0]?.[1]).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: expect.any(String),
    auto: true,
  });
  expect(launch.prepare).not.toHaveBeenCalled();
  // The busy answer arms the runner's one retry; it asks again with the same session id.
  const retry = await waitFor(() => {
    const call = timeouts.mock.calls.find((args) => args[1] === 60_000);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  await act(async () => retry());
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));
  expect(line.start).toHaveBeenCalledTimes(2);
  const [first, second] = line.start.mock.calls.map((call) => call[1]);
  expect(second?.session_id).toBe(first?.session_id);
  expect(second?.auto).toBe(true);
  expect(launch.prepare.mock.calls[0]?.[2]).toBe(first?.session_id);
}, 30_000);

const retryTimer = (timeouts: { mock: { calls: unknown[][] } }) =>
  timeouts.mock.calls.find((args) => args[1] === 60_000);

test("R1: card_started is one call and the card is not asked again", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line } = mount({ auto: [CODE_ID] });
  line.start.mockRejectedValue(new CardLineApiError("card_started"));
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  await settled();
  await settled();
  // A refusal that is not a wait arms no retry, so nothing asks again.
  expect(retryTimer(timeouts)).toBeUndefined();
  expect(line.start).toHaveBeenCalledTimes(1);
}, 30_000);

test("R1: a lost answer (not the client's own error) is asked again later with the same session id", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line, launch } = mount({ auto: [CODE_ID] });
  line.start.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  const retry = await waitFor(() => {
    const call = retryTimer(timeouts);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  await act(async () => retry());
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));
  expect(line.start).toHaveBeenCalledTimes(2);
  const [first, second] = line.start.mock.calls.map((call) => call[1]);
  expect(second?.session_id).toBe(first?.session_id);
}, 30_000);

test.each(["auto_held", "auto_full"])(
  "N1: %s stops the pass, so one call on that read although other todo cards wait",
  async (code) => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const { line } = mount({
      auto: [CODE_ID],
      moreTodo: ["kanban/second.md", "kanban/third.md"],
    });
    line.start.mockRejectedValue(new CardLineApiError(code));
    await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
    await settled();
    await settled();
    expect(line.start).toHaveBeenCalledTimes(1);
    // It is kept as a wait: the one retry is armed.
    expect(retryTimer(timeouts)).toBeTruthy();
  },
  30_000,
);

test.each(["overloaded", "card_cleaning", "limit", "folder_busy"])(
  "%s is a wait: the card is asked again later with the same session id",
  async (code) => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const { line } = mount({ auto: [CODE_ID] });
    line.start.mockRejectedValueOnce(new CardLineApiError(code));
    await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
    const retry = await waitFor(() => {
      const call = retryTimer(timeouts);
      expect(call).toBeTruthy();
      return call?.[0] as () => void;
    });
    await act(async () => retry());
    await waitFor(() => expect(line.start).toHaveBeenCalledTimes(2));
    const [first, second] = line.start.mock.calls.map((call) => call[1]);
    expect(second?.session_id).toBe(first?.session_id);
  },
  30_000,
);

test("R1: a claim whose thread does not start is not asked again", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line, launch } = mount({ auto: [CODE_ID] });
  // The fake launch API's prepare refuses, so no thread starts after the claim lands.
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));
  await settled();
  await settled();
  expect(retryTimer(timeouts)).toBeUndefined();
  expect(line.start).toHaveBeenCalledTimes(1);
  expect(launch.prepare).toHaveBeenCalledTimes(1);
}, 30_000);

test("a project that is not switched on starts nothing by itself", async () => {
  const { line } = mount();
  await openKanban();
  await tileOf(TODO_REF).findByRole("button", { name: "Start" });
  expect(line.start).not.toHaveBeenCalled();
}, 30_000);

test("R1: a busy wake of a code card claims its run through Start, then opens the thread under that id, with no late bind", async () => {
  const { line, launch, bots, socket } = mount({ todoStatus: "blocked" });
  await settled();
  // The Engineer's main chat is mid-turn, so the wake goes to a task thread.
  for (const seq of [1, 2]) {
    await act(async () =>
      socket.receive({
        v: 2,
        type: "vault.sessions",
        session_id: "",
        generation: "",
        request_id: "",
        seq,
        data: { live: [engineer.chat_session_id], others: [] },
      }),
    );
  }
  await act(async () =>
    socket.receive({
      v: 2,
      type: "user.message",
      session_id: engineer.chat_session_id,
      generation: GENERATION,
      request_id: "",
      seq: 1,
      data: { text: "Working", command: "", at: AT },
    }),
  );
  await openKanban();
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  await click(await screen.findByRole("button", { name: "A · Ship now" }));
  const undo = await waitFor(() => {
    const call = timeouts.mock.calls.find((args) => args[1] === UNDO_MS);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  await act(async () => undo());
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));

  expect(line.start).toHaveBeenCalledTimes(1);
  const body = line.start.mock.calls[0]?.[1];
  expect(body).toEqual({ ref: TODO_REF, bot_id: ENGINEER, session_id: expect.any(String) });
  expect(launch.prepare.mock.calls[0]?.[2]).toBe(body?.session_id);
  expect(line.start.mock.invocationCallOrder[0]).toBeLessThan(
    launch.prepare.mock.invocationCallOrder[0] ?? 0,
  );
  expect(bots.cardRun).not.toHaveBeenCalled();
}, 30_000);

test.each(["card_changed", "vault_not_ordinary"])(
  "a busy wake whose Start answers %s goes the old way: a thread, then the late bind",
  async (code) => {
    const { line, launch, socket } = mount({ todoStatus: "blocked" });
    line.start.mockRejectedValueOnce(new CardLineApiError(code));
    await settled();
    for (const seq of [1, 2]) {
      await act(async () =>
        socket.receive({
          v: 2,
          type: "vault.sessions",
          session_id: "",
          generation: "",
          request_id: "",
          seq,
          data: { live: [engineer.chat_session_id], others: [] },
        }),
      );
    }
    await act(async () =>
      socket.receive({
        v: 2,
        type: "user.message",
        session_id: engineer.chat_session_id,
        generation: GENERATION,
        request_id: "",
        seq: 1,
        data: { text: "Working", command: "", at: AT },
      }),
    );
    await openKanban();
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    await click(await screen.findByRole("button", { name: "A · Ship now" }));
    const undo = await waitFor(() => {
      const call = timeouts.mock.calls.find((args) => args[1] === UNDO_MS);
      expect(call).toBeTruthy();
      return call?.[0] as () => void;
    });
    await act(async () => undo());
    await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));
    expect(line.start).toHaveBeenCalledTimes(1);
    // Not claimed: the thread starts under its own session id, not the one Start was sent.
    expect(launch.prepare.mock.calls[0]?.[2]).not.toBe(line.start.mock.calls[0]?.[1].session_id);
  },
  30_000,
);
