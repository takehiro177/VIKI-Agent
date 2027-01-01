// A Bot's Home as App wires it (P10): the card's worktree chip with its facts, the usage line, a
// lesson with Apply and a closed card's result, and the reads that run only while that Home is on
// screen. The components' own behaviour is `RightRail/BotHome*.unit.test`.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, sessionRow } from "../../accept/m3b/fakes";
import type { AccountApi, PlanLimitReading } from "../../clients/app/accountApi";
import type { CardLineApi } from "../../clients/code/cardLineApi";
import type { CodeApi } from "../../clients/code/codeApi";
import { type RootsApi, RootsApiError, type WorktreeJson } from "../../clients/code/rootsApi";
import type { HealthJson, SyncApi } from "../../clients/code/syncApi";
import type {
  BotLearningApi,
  LearningOverview,
  LearningProposal,
} from "../../clients/messaging/botLearningApi";
import type { BotCardRun, BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type { BotUsageApi, UsageSummary } from "../../clients/messaging/botUsageApi";
import { blankProfileDocument, type ProfileApi } from "../../clients/profiles/profileApi";
import type {
  PreparedProfilePreview,
  ProfileLaunchApi,
} from "../../clients/profiles/profileLaunchApi";
import { botTaskLabel, taskCopies } from "../../components/Bots/botTaskLabel";
import { reviewKey } from "../../components/Kanban/cardChecks";
import { t } from "../../i18n/t";
import { refreshRoots, resetRoots } from "../../state/sessionRoots";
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
import { fakePullsApi, pullJson } from "../projects/testProjects";

const BOT = "00000000-0000-4000-8000-000000000001";
const PROFILE = "00000000-0000-4000-8000-000000000002";
const SESSION = "00000000-0000-4000-8000-000000000003";
const PREPARED = "00000000-0000-4000-8000-000000000005";
const PLAIN = "00000000-0000-4000-8000-000000000009";
const LIVE_RUN = "00000000-0000-4000-8000-0000000000a1";
const CODE_ID = "55555555-5555-4555-8555-555555555555";
const WORKTREE_ID = "77777777-7777-4777-8777-777777777777";
const PROPOSAL = "88888888-8888-4888-8888-888888888888";
const STAMP = "2026-10-14T00:00:00.000Z";
const LIVE_REF = "kanban/live.md";
const DONE_REF = "kanban/shipped.md";
const BASE_OID = "b".repeat(40);
const HEAD = "c".repeat(40);
const BRANCH = "viki/bot-20261205-a1b2c3";
const UP_ARROW = "\u2191";
const REVIEW_LINE = "- 2026-10-14 · research · review · this card · ready for review · none";
const REVIEW_KEY = await reviewKey(REVIEW_LINE);

beforeEach(() => {
  sessionStorage.clear();
  resetRoots();
  // Wide enough that the right sidebar is on screen, as the thread test in botHome.unit does.
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  resetRoots();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(document, "visibilityState");
  Reflect.deleteProperty(document, "hidden");
});

const identity = blankProfileDocument().identity;
identity.name = "Research";
identity.purpose = "Look things up";
const bot: BotRow = {
  bot_id: BOT,
  profile_id: PROFILE,
  workspace_id: FAKE_WORKSPACE_ID,
  chat_session_id: SESSION,
  state_revision: 1,
  created_at: STAMP,
  updated_at: STAMP,
  profile: { revision: 1, archived: false, identity },
  workspace: { name: "My notes", policy: "ordinary", active: true },
  chat: { profile_revision: 1, started: false, archived: false },
  routine_ids: [],
  delivery: { enabled: false, available: false, reason: "not_connected" },
  latest_delivery: null,
};
const prepared: PreparedProfilePreview = {
  launchable: true,
  fields: [],
  blockers: [],
  warnings: [],
  prefs: { mode: "default", effort: "high", model: null },
  session_id: SESSION,
  profile_id: PROFILE,
  profile_revision: 1,
  generation: PREPARED,
  workspace_id: FAKE_WORKSPACE_ID,
  workspace_revision: 1,
  policy: "ordinary",
  policy_revision: 1,
  settings_revision: 0,
  runtime: "claude",
  capability_key: "a".repeat(64),
  draft: { key: SESSION, revision: 0, text: "", saved_at: null, attachments: [] },
  identity: { ...identity, profile_revision: 1 },
  started: false,
};
const liveRun: BotCardRun = {
  ref: LIVE_REF,
  kind: "task",
  review_key: null,
  fixes: 0,
  state: "live",
  started_at: "2026-11-09T00:00:00.000Z",
  ended_at: null,
  session_id: LIVE_RUN,
};

const pending = () => new Promise<never>(() => {});
const codeApi: CodeApi = {
  tree: pending,
  file: pending,
  search: pending,
  changes: pending,
  diff: pending,
  save: pending,
};

const cardCopy: WorktreeJson = {
  worktree_id: WORKTREE_ID,
  workspace_id: CODE_ID,
  branch: BRANCH,
  base_oid: BASE_OID,
  path: "C:/home/me/work/bots/fix-login",
  state: "ready",
  created_at: STAMP,
  updated_at: STAMP,
  origin: "bot",
  name: "fix-login",
  purpose: "",
  pinned: false,
  card: { vault_id: FAKE_WORKSPACE_ID, ref: LIVE_REF },
  bot_copy: {
    kind: "task",
    bot_name: "Research",
    title: null,
    released: false,
    tasks: { vault_id: FAKE_WORKSPACE_ID, session_ids: [LIVE_RUN] },
  },
};

function rootsApi() {
  return {
    roots: vi.fn(async () => ({ roots: [], truncated: false })),
    worktrees: vi.fn(async () => ({ worktrees: [cardCopy], truncated: false })),
    record: vi.fn(),
    create: vi.fn(),
    done: vi.fn(),
    remove: vi.fn(),
    archives: vi.fn(async () => ({ enabled: false, archives: [] })),
    cleanup: vi.fn(async () => {
      throw new RootsApiError("unavailable");
    }),
    restore: vi.fn(async () => {
      throw new RootsApiError("unavailable");
    }),
  } as unknown as RootsApi & { worktrees: ReturnType<typeof vi.fn> };
}

function syncApi() {
  return {
    health: vi.fn(
      async (workspaceId: string, worktreeId?: string | null): Promise<HealthJson> => ({
        workspace_id: workspaceId,
        base: { name: "origin/main", oid: BASE_OID, remote: "origin" },
        main: worktreeId ? null : { branch: "main", changes: 0, truncated: false },
        worktrees:
          workspaceId === CODE_ID
            ? [
                {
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
                },
              ]
            : [],
      }),
    ),
    fetch: vi.fn(),
    update: vi.fn(),
    abort: vi.fn(),
  } as unknown as SyncApi & { health: ReturnType<typeof vi.fn> };
}

/** The vault's cards, all tagged for the research Bot: one working (or in review), one done.
 * Their body carries the Verifier's verdict. */
function cardVault(review = false) {
  const cards = [
    { ref: LIVE_REF, title: "Fix the login", status: review ? "review" : "working" },
    { ref: DONE_REF, title: "Ship the report", status: "done" },
  ];
  const api = {
    entries: vi.fn().mockResolvedValue({
      entries: cards.map((card) => ({
        ref: card.ref,
        title: card.title,
        modified: review ? Date.parse(STAMP) / 1000 : 1,
      })),
      partial: false,
      partial_reasons: [],
      omitted: 0,
    }),
    metadata: vi.fn().mockImplementation(async (_id, refs: string[]) => ({
      items: refs.map((ref) => {
        const card = cards.find((item) => item.ref === ref);
        return {
          ref,
          state: "ready",
          reason: null,
          read_bytes: 1,
          display_metadata: {
            state: "ready",
            frontmatter_state: "ready",
            heading_state: "absent",
            display_title: card?.title ?? ref,
            title_source: "title",
            tags: ["owner/research"],
            type: "card",
            status: card?.status ?? "todo",
          },
        };
      }),
      partial: false,
      partial_reasons: [],
      read_bytes: refs.length,
      omitted: 0,
    })),
    note: vi.fn(async () => ({
      note: {
        source:
          "---\ntype: card\nstatus: done\nmodified: 2026-12-05\n---\n\n" +
          "## Summary\nWhat: Ship it.\n\n## Check\nVerdict: PASS\n" +
          (review ? `\n## Handoff\n${REVIEW_LINE}\n` : ""),
        sha256: "a".repeat(64),
      },
    })),
    backlinks: vi.fn(pending),
    history: vi.fn(pending),
    bookmarks: vi.fn().mockResolvedValue({ bookmarks: [] }),
    recovery: async () => [],
  };
  return api as unknown as VaultApi & { note: ReturnType<typeof vi.fn> };
}

function usageApi() {
  const summary = vi.fn(
    async () =>
      ({
        dates: ["2026-12-06", "2026-12-07"],
        daily: [{ date: "2026-12-07", bot_id: BOT, tokens: 1_200_000, calls: 4 }],
        bots_omitted: 0,
      }) as unknown as UsageSummary,
  );
  return { summary, trace: vi.fn() } as unknown as BotUsageApi & {
    summary: ReturnType<typeof vi.fn>;
  };
}

function limitsApi() {
  const reading: PlanLimitReading = {
    observed_at: new Date().toISOString(),
    status: "allowed",
    limiting: null,
    utilization: null,
    resets_at: null,
    windows: [
      { id: "five_hour", utilization: 0.2, resets_at: Date.now() / 1000 + 3 * 3600 },
      {
        id: "seven_day",
        utilization: 0.38,
        resets_at: Date.now() / 1000 + 3 * 24 * 3600,
      },
    ],
  };
  return { limits: vi.fn(async () => reading), startLogin: vi.fn() } satisfies AccountApi;
}

function learningApi() {
  const proposal: LearningProposal = {
    proposal_id: PROPOSAL,
    op: "lesson_add",
    state: "open",
    claim: "Check the label before filing a ticket",
    target_claim: "",
    why: "Seen twice",
    evidence: [{ session_id: LIVE_RUN, quote: null }],
    result_id: null,
    created_at: new Date(Date.now() - 3 * 3600_000).toISOString(),
    decided_at: null,
  };
  const overview = {
    bot_id: BOT,
    running: null,
    records_readable: true,
    records_kept: "vault",
    runs: [],
    proposals: [proposal],
    records: [],
    tainted_sessions: [],
    episodes: { unreflected: 0, last_finished_at: null },
    legacy_files: 0,
  } satisfies LearningOverview;
  return {
    openAll: vi.fn(async () => ({
      workspace_id: FAKE_WORKSPACE_ID,
      proposals: [{ ...proposal, bot_id: BOT }],
    })),
    overview: vi.fn(async () => overview),
    start: vi.fn<BotLearningApi["start"]>(),
    importLegacy: vi.fn<BotLearningApi["importLegacy"]>(),
    decide: vi.fn(async () => "applied" as const),
    untaint: vi.fn<BotLearningApi["untaint"]>(),
  } satisfies BotLearningApi;
}

function shellApi() {
  const vault = workspaceFixture({ root_physical_id: "1:2" });
  const code = workspaceFixture({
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

/** A Verifier whose ended check passed the card's current Handoff line. */
const verifier: BotRow = {
  ...bot,
  bot_id: "00000000-0000-4000-8000-0000000000c1",
  profile_id: "00000000-0000-4000-8000-0000000000c2",
  chat_session_id: "00000000-0000-4000-8000-0000000000c3",
  profile: { revision: 1, archived: false, identity: { ...identity, name: "Verifier" } },
  card_runs: [
    {
      ...liveRun,
      kind: "check",
      review_key: REVIEW_KEY,
      state: "ended",
      ended_at: STAMP,
      started_at: STAMP,
      session_id: "00000000-0000-4000-8000-0000000000c4",
    },
  ],
};

function mount(withTask = false, otherRuns: BotCardRun[] = [], review = false, codex = false) {
  const preview = codex ? { ...prepared, runtime: "codex", started: true } : prepared;
  const worked: BotCardRun = review
    ? { ...liveRun, state: "ended", started_at: "2026-10-13T00:00:00.000Z", ended_at: STAMP }
    : liveRun;
  const row: BotRow = { ...bot, card_runs: [worked, ...otherRuns] };
  const bots = {
    groups: vi.fn(),
    removeGroup: vi.fn().mockResolvedValue(undefined),
    threads: vi.fn().mockResolvedValue({ bot_id: BOT, threads: [], has_more: false }),
    list: vi.fn().mockResolvedValue({
      bots: review ? [row, verifier] : [row],
      scheduler: { state: "running", attended: true, paused: false },
    }),
    get: vi.fn().mockResolvedValue({
      bot: row,
      chat_status: { state: "prepared", blockers: [] },
    }),
    create: vi.fn(),
    chat: vi.fn().mockResolvedValue({ bot_id: BOT, state_revision: 1, preview }),
    newChat: vi.fn(),
    setDelivery: vi.fn(),
    remove: vi.fn(),
    reset: vi.fn(),
  } satisfies BotsApi;
  const profiles: ProfileApi = {
    list: vi.fn().mockResolvedValue([]),
    get: vi.fn(),
    create: vi.fn(),
    revise: vi.fn(),
    archive: vi.fn(),
    duplicate: vi.fn(),
    compare: vi.fn(),
  };
  const launch: ProfileLaunchApi = {
    capabilities: vi.fn(),
    models: vi.fn().mockResolvedValue({ models: [] }),
    prepare: vi.fn(),
    inspect: vi.fn().mockResolvedValue(preview),
  };
  const vault = cardVault(review);
  if (withTask) {
    bots.threads.mockResolvedValue({
      bot_id: BOT,
      threads: [
        {
          session_id: LIVE_RUN,
          title: "Research",
          created_at: STAMP,
          started: true,
          archived: false,
          profile_revision: 1,
        },
      ],
      has_more: false,
    });
    vi.mocked(launch.inspect).mockResolvedValue({ ...prepared, session_id: LIVE_RUN });
  }
  const roots = rootsApi();
  const sync = syncApi();
  const pulls = fakePullsApi(WORKTREE_ID, null);
  const usage = usageApi();
  const limits = limitsApi();
  const learning = learningApi();
  const { viki, socket } = fakeViki();
  const props: AppProps = {
    viki,
    rest: fakeRest({
      sessions: [
        sessionRow({ session_id: PLAIN, title: "Plain chat" }),
        ...(codex
          ? [
              sessionRow({
                session_id: SESSION,
                title: "Research",
                bot: true,
                bot_id: BOT,
                bot_role: "chat",
                provider: "codex",
              }),
            ]
          : []),
        ...(withTask
          ? [
              sessionRow({
                session_id: LIVE_RUN,
                title: "Research",
                bot: true,
                bot_id: BOT,
                bot_role: "chat",
              }),
            ]
          : []),
      ],
    }),
    durable: fakeDurable(),
    shell: shellApi(),
    codeApi,
    rootsApi: roots,
    syncApi: sync,
    pullsApi: pulls.api,
    botsApi: bots,
    profileApi: profiles,
    profileLaunchApi: launch,
    vaultApi: vault,
    botUsageApi: usage,
    accountApis: { claude: limits },
    botLearningApi: learning,
    ...(review ? { cardLineApi: {} as CardLineApi } : {}),
  };
  render(<App {...props} />);
  act(() => socket.open());
  return { roots, sync, pulls, usage, limits, learning, vault };
}

async function settled() {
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
/** The Bot's main chat in front, through the Bots page as a person opens it. */
async function openBotChat() {
  const trigger = screen.getByRole("button", { name: "Add or manage Bots" });
  trigger.focus();
  await act(async () => {
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
  });
  await click(screen.getByRole("menuitem", { name: "Manage Bots" }));
  await click(screen.getByRole("button", { name: "Research" }));
  await click(screen.getByRole("button", { name: "Open conversation" }));
  await settled();
}
const home = () => within(screen.getByRole("region", { name: "Bot activity" }));
const homeOrNull = () => screen.queryByRole("region", { name: "Bot activity" });
async function openPlainChat() {
  await click(document.querySelector(`.sess[data-session-id="${PLAIN}"]`) as Element);
}
function setVisibility(state: "visible" | "hidden"): void {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => state === "hidden" });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}
/** The reads Bot Home alone makes. The Bots page that opens the chat reads Learning too, so a
 * test compares these before and after, never against zero for Learning. */
const homeReads = (app: ReturnType<typeof mount>) => ({
  usage: app.usage.summary.mock.calls.length,
  overview: app.learning.overview.mock.calls.length,
  pulls: vi.mocked(app.pulls.api.project).mock.calls.length,
  roots: app.roots.worktrees.mock.calls.length,
});

test("task labels refuse ambiguous, released and out-of-scope copies and do not repeat PR numbers", () => {
  const folder = workspaceFixture({ workspace_id: CODE_ID, kind: "code" });
  const copies = (trees: WorktreeJson[]) => taskCopies(FAKE_WORKSPACE_ID, trees, [folder]);
  const botCopy = cardCopy.bot_copy;
  if (!botCopy) throw new Error("Missing Bot copy");
  const known = copies([cardCopy]);
  expect(known.get(LIVE_RUN)).toBe(cardCopy);
  expect(known.has(PLAIN)).toBe(false);
  expect(copies([cardCopy, { ...cardCopy, worktree_id: "second" }]).get(LIVE_RUN)).toBeNull();
  expect(copies([{ ...cardCopy, bot_copy: { ...botCopy, released: true } }]).size).toBe(0);
  expect(taskCopies("elsewhere", [cardCopy], [folder]).size).toBe(0);
  expect(taskCopies(FAKE_WORKSPACE_ID, [cardCopy], [{ ...folder, policy: "protected" }]).size).toBe(
    0,
  );
  const row = { worktree_id: WORKTREE_ID, pull: pullJson(HEAD), head_matches: true, others: [] };
  const pulls = new Map([
    [CODE_ID, { status: "ok" as const, refusal: null, byWorktree: new Map([[WORKTREE_ID, row]]) }],
  ]);
  const label = (title: string) => botTaskLabel(bot, LIVE_RUN, title, null, known, pulls);
  expect(label("Fix PR #41").pr).toBe("");
  expect(label("Process issue #41").pr).toBe("PR #41");
  expect(label("Check #410").pr).toBe("PR #41");
  expect(botTaskLabel(bot, PLAIN, "Another task", null, known, pulls).pr).toBe("");
});

test("a task opened from Bots shows its Kanban title and the bound worktree PR once", async () => {
  const app = mount(true);
  app.pulls.state.pull = pullJson(HEAD, { head_ref_name: BRANCH });
  await settled();
  const rail = within(screen.getByRole("region", { name: "Bots and their chats" }));
  await click(rail.getByRole("button", { name: "Research chats" }));
  await click(rail.getByRole("button", { name: /Fix the login/ }));
  const bar = screen.getByRole("navigation", { name: "Bot chat" });
  expect(bar.textContent).toContain("Fix the login");
  expect(bar.textContent?.match(/PR #41/g)).toHaveLength(1);
  expect(rail.getByRole("button", { name: /Fix the login/ }).textContent).toContain("PR #41");
  expect(app.pulls.api.project).toHaveBeenCalledTimes(1);
  setVisibility("hidden");
  await settled();
  app.pulls.api.project.mockRejectedValueOnce(new Error("unavailable"));
  setVisibility("visible");
  await settled();
  expect(app.pulls.api.project).toHaveBeenCalledTimes(2);
  expect(bar.textContent).not.toContain("#41");
  expect(bar.textContent).toContain("Fix the login");
  expect(rail.getByRole("button", { name: /Fix the login/ }).textContent).not.toContain("#41");
  await openPlainChat();
  expect(screen.queryByRole("navigation", { name: "Bot chat" })).toBeNull();
});

test("Work and Home poll a visible sibling PR once per minute when the task has none", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    const other = {
      ...liveRun,
      session_id: "sibling",
      ref: DONE_REF,
      state: "ended" as const,
      ended_at: STAMP,
    };
    const app = mount(true, [other]);
    const sibling = {
      ...cardCopy,
      name: "report",
      worktree_id: "second",
      branch: "report",
      card: { vault_id: FAKE_WORKSPACE_ID, ref: DONE_REF },
      bot_copy: {
        ...cardCopy.bot_copy,
        tasks: { vault_id: FAKE_WORKSPACE_ID, session_ids: ["sibling"] },
      },
    };
    app.roots.worktrees.mockResolvedValue({ worktrees: [cardCopy, sibling], truncated: false });
    app.pulls.api.project.mockImplementation(async (workspace_id) => ({
      workspace_id,
      worktrees: [
        { worktree_id: WORKTREE_ID, pull: null, head_matches: false, others: [] },
        {
          worktree_id: "second",
          pull: pullJson(HEAD, { head_ref_name: "report" }),
          head_matches: true,
          others: [],
        },
      ],
    }));
    await settled();
    const rail = within(screen.getByRole("region", { name: "Bots and their chats" }));
    await click(rail.getByRole("button", { name: "Research chats" }));
    expect(app.pulls.api.project).not.toHaveBeenCalled();
    await click(rail.getByRole("button", { name: /Fix the login/ }));
    await click(screen.getByRole("tab", { name: "Work" }));
    expect(screen.getByRole("region", { name: "Bot work" }).textContent).toContain("#41");
    expect(screen.getByRole("navigation", { name: "Bot chat" }).textContent).not.toContain("#41");
    expect(app.pulls.api.project).toHaveBeenCalledTimes(1);
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(app.pulls.api.project).toHaveBeenCalledTimes(2);
    await click(screen.getByRole("tab", { name: "Overview" }));
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(app.pulls.api.project).toHaveBeenCalledTimes(2);
    await click(screen.getByRole("tab", { name: "Home" }));
    await click(
      home().getByRole("button", { name: new RegExp(`^${t("bots.home.group.closed")}`) }),
    );
    await act(async () => vi.advanceTimersByTimeAsync(60_000));
    expect(app.pulls.api.project).toHaveBeenCalledTimes(3);
  } finally {
    vi.useRealTimers();
  }
});

test("a Codex Bot's Home shows no usage line and asks for no Claude plan reading", async () => {
  const app = mount(false, [], false, true);
  await settled();
  // The initial ordinary chat can read Claude usage before opening the Bot.
  app.limits.limits.mockClear();
  await openBotChat();
  expect(home().getByRole("button", { name: /^fix-login/ })).toBeTruthy();
  expect(home().queryByRole("region", { name: "Usage" })).toBeNull();
  expect(app.limits.limits).not.toHaveBeenCalled();
});

test("a Bot's Home shows a chip with facts, the usage line, a lesson with Apply and a closed result", async () => {
  const app = mount();
  await settled();
  await openBotChat();

  // The working card's worktree: name, stage, then the facts the store read.
  const chip = home().getByRole("button", { name: /^fix-login/ });
  expect(chip.textContent).toContain(`${UP_ARROW}1`);
  expect(chip.textContent).toContain("no PR");

  // Home shows weekly plan usage. Today's use is on Bots > Usage, whose summary a Home never
  // asks for (it runs a full server capture under the store's write lock).
  const usage = home().getByRole("region", { name: "Usage" });
  expect(usage.textContent).toContain("38% of the weekly limit");
  expect(usage.textContent).not.toContain("tokens today");
  expect(app.usage.summary).not.toHaveBeenCalled();

  // The lesson: its source is the card whose run holds the evidence session; Apply decides it.
  expect(home().getByText("Check the label before filing a ticket")).toBeTruthy();
  expect(home().getByText(/From .Fix the login./)).toBeTruthy();
  await click(home().getByRole("button", { name: t("bots.learning.apply") }));
  expect(app.learning.decide).toHaveBeenCalledWith(PROPOSAL, "apply");

  // Closed is folded: no body is read until it opens, then the verdict reads.
  const readOf = (ref: string) =>
    app.vault.note.mock.calls.filter((call: unknown[]) => call[1] === ref).length;
  expect(readOf(DONE_REF)).toBe(0);
  await click(home().getByRole("button", { name: new RegExp(`^${t("bots.home.group.closed")}`) }));
  expect(readOf(DONE_REF)).toBe(1);
  expect(home().getByText(t("kanban.card.reported_pass"))).toBeTruthy();
  expect(home().queryByText(t("kanban.card.verifier_pass"))).toBeNull();
});

test("the chip opens the worktree's page", async () => {
  mount();
  await settled();
  await openBotChat();
  await click(home().getByRole("button", { name: /^fix-login/ }));
  // Projects is in front with the worktree's page, so the chat's sidebar Home is gone.
  expect(homeOrNull()).toBeNull();
  expect(document.querySelector(".projects-view, [data-view='projects']")).not.toBeNull();
});

test("a Home that is not on screen reads no lessons or pull requests; on screen it reads", async () => {
  setVisibility("hidden");
  const app = mount();
  await settled();
  await openBotChat();
  expect(homeOrNull()).not.toBeNull();
  const hidden = homeReads(app);
  expect(hidden.pulls).toBe(0);

  setVisibility("visible");
  await settled();
  const shown = homeReads(app);
  expect(shown.usage).toBe(0);
  expect(shown.overview).toBe(hidden.overview + 1);
  expect(shown.pulls).toBe(1);
  expect(shown.roots).toBeGreaterThan(hidden.roots);
});

test("Work refreshes worktree and PR data while leaving lessons on Home", async () => {
  const app = mount();
  await settled();
  await openBotChat();
  const first = homeReads(app);
  expect(first.usage).toBe(0);
  expect(first.pulls).toBe(1);

  // Work shows project data without showing vault-wide counts or the Bot's Home.
  await click(screen.getByRole("tab", { name: "Work" }));
  expect(homeOrNull()).toBeNull();
  expect(screen.getByRole("region", { name: "Bot work" })).toBeTruthy();
  expect(homeReads(app)).toEqual({ ...first, roots: first.roots + 1, pulls: first.pulls + 1 });

  // Overview must not keep polling the hidden Bot work tab.
  const afterWork = homeReads(app);
  await click(screen.getByRole("tab", { name: "Overview" }));
  expect(document.querySelector('[aria-label="Bot work"]')).toBeNull();
  expect(homeReads(app)).toEqual(afterWork);

  // Back on Home it reads the lessons and the projects again.
  await click(screen.getByRole("tab", { name: "Home" }));
  const back = homeReads(app);
  expect(back.overview).toBe(first.overview + 1);
  expect(back.pulls).toBe(first.pulls + 2);

  // A plain chat has no Bot Home.
  await openPlainChat();
  expect(homeOrNull()).toBeNull();
  expect(homeReads(app)).toEqual(back);
});

test("a failed worktree refresh withdraws a task PR until its binding is confirmed", async () => {
  const app = mount(true);
  app.pulls.state.pull = pullJson(HEAD, { head_ref_name: BRANCH });
  await settled();
  const rail = within(screen.getByRole("region", { name: "Bots and their chats" }));
  await click(rail.getByRole("button", { name: "Research chats" }));
  await click(rail.getByRole("button", { name: /Fix the login/ }));
  const bar = screen.getByRole("navigation", { name: "Bot chat" });
  expect(bar.textContent).toContain("PR #41");
  const api = app.roots;
  app.roots.worktrees.mockRejectedValueOnce(new Error("unavailable"));
  await act(async () => {
    await expect(refreshRoots(api)).rejects.toThrow("unavailable");
  });
  expect(bar.textContent).not.toContain("#41");
  expect(bar.textContent).toContain("Fix the login");
  vi.mocked(app.roots.roots).mockResolvedValueOnce({ roots: [], truncated: true });
  await act(() => refreshRoots(api));
  expect(bar.textContent).toContain("PR #41");
});

test("a Bot's Home says that a passed card's publish still waits", async () => {
  mount(false, [], true);
  await settled();
  await openBotChat();
  expect(await home().findByText(t("kanban.card.publish_waiting"))).toBeTruthy();
});
