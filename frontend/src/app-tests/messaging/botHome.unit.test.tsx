// Bot Home in App: which chats get it, when it reads the vault, the Kanban count on the rail and
// Open chat through App's guarded path. The cards' own behaviour is `RightRail/BotHome.unit.test`.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { RoutineItem, RoutinesApi } from "../../clients/automation/routinesApi";
import { createFakeDecisionLoopApi } from "../../clients/decisionLoop/fake";
import type { BotCardRun, BotRow, BotsApi, BotThreads } from "../../clients/messaging/botsApi";
import type { SavedBotThread } from "../../clients/messaging/botThreadGroups";
import {
  blankProfileDocument,
  type ProfileApi,
  type ProfileSummary,
} from "../../clients/profiles/profileApi";
import {
  type PreparedProfilePreview,
  type ProfileLaunchApi,
  ProfileLaunchApiError,
} from "../../clients/profiles/profileLaunchApi";
import { t } from "../../i18n/t";
import type { Envelope } from "../../protocol";
import { serializeLayout } from "../../state/paneFormat";
import { openTab, openThread, singlePane } from "../../state/panes";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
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

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const BOT = "00000000-0000-4000-8000-000000000001";
const PROFILE = "00000000-0000-4000-8000-000000000002";
const SESSION = "00000000-0000-4000-8000-000000000003";
const PREPARED = "00000000-0000-4000-8000-000000000005";
const LIVE_RUN = "00000000-0000-4000-8000-0000000000a1";
const STAMP = "2026-10-14T00:00:00.000Z";
const NEEDS_REF = "kanban/decide.md";
const LIVE_REF = "kanban/live.md";
const ODD_REF = "kanban/odd.md";
const TODO_REF = "kanban/later.md";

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
  routine_ids: ["r-bot"],
  delivery: { enabled: false, available: false, reason: "not_connected" },
  latest_delivery: null,
};
const verifier: BotRow = {
  ...bot,
  bot_id: "00000000-0000-4000-8000-0000000000c1",
  profile_id: "00000000-0000-4000-8000-0000000000c3",
  chat_session_id: "00000000-0000-4000-8000-0000000000c2",
  profile: { revision: 1, archived: false, identity: { ...identity, name: "Verifier" } },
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
const runOf = (ref: string, session_id: string): BotCardRun => ({
  ref,
  kind: "task",
  review_key: null,
  fixes: 0,
  state: "live",
  started_at: "2026-11-09T00:00:00.000Z",
  ended_at: null,
  session_id,
});

interface CardSpec {
  ref: string;
  title: string;
  status: string;
}
function cardVault(cards: readonly CardSpec[]): VaultApi {
  return {
    entries: vi.fn().mockResolvedValue({
      entries: cards.map((card) => ({ ref: card.ref, title: card.title, modified: 1 })),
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
    note: vi.fn(() => new Promise<never>(() => {})),
    backlinks: vi.fn(() => new Promise<never>(() => {})),
    history: vi.fn(() => new Promise<never>(() => {})),
    bookmarks: vi.fn().mockResolvedValue({ bookmarks: [] }),
  } as unknown as VaultApi;
}
const NEEDS: CardSpec = { ref: NEEDS_REF, title: "Decide the plan", status: "blocked" };
const LIVE: CardSpec = { ref: LIVE_REF, title: "Running card", status: "working" };
const ODD: CardSpec = { ref: ODD_REF, title: "Odd run card", status: "working" };
const LATER: CardSpec = { ref: TODO_REF, title: "Later card", status: "todo" };

function routineItem(routine_id: string, name: string): RoutineItem {
  return {
    routine_id,
    name,
    state: "enabled",
    current_revision: 1,
    state_revision: 1,
    schedule: { kind: "daily", timezone: "Asia/Tokyo" },
    next_run: "2099-01-01T00:00:00Z",
    last_run: null,
    last_attempt: null,
    active_run: null,
  };
}
async function settled() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

interface SetupOptions {
  /** Saved shared threads of the vault, listed under the Bots section. */
  threads?: SavedBotThread[];
  /** Further Bots beside the research seat's. */
  more?: BotRow[];
  decisionApi?: AppProps["decisionApi"];
  /** The REST fake, to list the chats a restored layout names, and the clients that draw a tab
   * strip (organization, session windows) in the window that restores it. */
  rest?: AppProps["rest"];
  tabs?: Pick<AppProps, "organization" | "sessionWindowsApi">;
  /** Runs on the fakes before the first render, to hold back or fail one of their answers. */
  prepare?: (fakes: { bots: BotsApi; launch: ProfileLaunchApi }) => void;
  betweenChats?: boolean;
}

function setup(vaultApi: VaultApi, cardRuns: BotCardRun[] = [], options: SetupOptions = {}) {
  const row: BotRow = { ...bot, card_runs: cardRuns };
  const bots = {
    groups: options.threads ? vi.fn().mockResolvedValue({ threads: options.threads }) : vi.fn(),
    removeGroup: vi.fn().mockResolvedValue(undefined),
    threads: vi.fn().mockResolvedValue({ bot_id: BOT, threads: [], has_more: false }),
    list: vi.fn().mockResolvedValue({
      bots: [row, ...(options.more ?? [])],
      scheduler: { state: "running", attended: true, paused: false },
    }),
    get: vi.fn().mockResolvedValue({
      bot: row,
      chat_status: { state: "prepared", blockers: [] },
    }),
    create: vi.fn(),
    chat: vi.fn().mockResolvedValue({ bot_id: BOT, state_revision: 1, preview: prepared }),
    newChat: vi.fn(),
    setDelivery: vi.fn(),
    remove: vi.fn(),
    reset: vi.fn(),
  } satisfies BotsApi;
  const profiles: ProfileApi = {
    list: vi.fn().mockResolvedValue([
      {
        profile_id: PROFILE,
        revision: 1,
        current_revision: 1,
        state_revision: 1,
        archived: false,
        created_at: STAMP,
        updated_at: STAMP,
        identity,
        runtime: blankProfileDocument().runtime,
        provenance: blankProfileDocument().provenance,
      } satisfies ProfileSummary,
    ]),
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
    inspect: vi
      .fn()
      .mockImplementation((id) =>
        id === SESSION
          ? Promise.resolve(prepared)
          : Promise.reject(new ProfileLaunchApiError(404, "not_found")),
      ),
  };
  const routinesApi = {
    list: vi.fn().mockResolvedValue({
      routines: [routineItem("r-bot", "Bot routine")],
      scheduler: { state: "running", attended: true, paused: false },
    }),
    run: vi.fn(),
  } as unknown as RoutinesApi;
  const workspace = workspaceFixture({ policy: "ordinary", root_physical_id: "12:34" });
  const shell = fakeShellApi({
    settings: settingsFixture({ "onboarding.completed": true }),
    capabilities: capabilitiesFixture({
      workspace: {
        active: {
          id: FAKE_WORKSPACE_ID,
          name: workspace.name,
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
      ...listingFixture([workspace]),
      active_id: FAKE_WORKSPACE_ID,
      selected_id: FAKE_WORKSPACE_ID,
      selected_by: "registration",
      chat_only: false,
    },
  });
  options.prepare?.({ bots, launch });
  const { viki, socket } = fakeViki();
  const props: AppProps = {
    viki,
    rest: options.rest ?? fakeRest(),
    durable: fakeDurable(),
    shell,
    botsApi: bots,
    profileApi: profiles,
    profileLaunchApi: launch,
    routinesApi,
    vaultApi,
    ...(options.decisionApi ? { decisionApi: options.decisionApi } : {}),
    ...(options.betweenChats
      ? { betweenChatsApi: { list: vi.fn(() => new Promise<never>(() => {})) } }
      : {}),
    ...options.tabs,
  };
  const view = render(<App {...props} />);
  act(() => socket.open());
  return { bots, viki, socket, ...view };
}

const sidebar = () => within(screen.getByRole("navigation", { name: "Navigation and sessions" }));
async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}
async function selectTab(name: "Home" | "Work") {
  await act(async () => {
    fireEvent.click(screen.getByRole("tab", { name }));
  });
  await settled();
}
async function openBots() {
  const trigger = screen.getByRole("button", { name: "Add or manage Bots" });
  trigger.focus();
  await act(async () => {
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: "Manage Bots" }));
  });
}
/** The Bot's main chat in front, through the Bots page as a person opens it. */
async function openBotChat() {
  await openBots();
  await click("Research");
  await click("Open conversation");
  await settled();
}
const activity = () => screen.queryByRole("region", { name: "Bot activity" });
const reads = (vaultApi: VaultApi) => vi.mocked(vaultApi.entries).mock.calls.length;

test("a routine the Bot gets while its chat is open shows in its Home", async () => {
  const bare = { ...bot, routine_ids: [] };
  const { bots, viki } = setup(cardVault([]), [], {
    prepare: (fakes) => {
      vi.mocked(fakes.bots.list).mockResolvedValue({
        bots: [bare],
        scheduler: { state: "running", attended: true, paused: false },
      });
    },
  });
  await settled();
  await openBotChat();
  await selectTab("Home");
  expect(screen.queryByText("Bot routine")).toBeNull();
  bots.list.mockResolvedValue({
    bots: [
      {
        ...bot,
        profile: { revision: 2, archived: false, identity: { ...identity, name: "Renamed" } },
        routine_ids: ["r-bot"],
      },
    ],
    scheduler: { state: "running", attended: true, paused: false },
  });
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await settled();
  expect(screen.getByText("Bot routine")).toBeTruthy();
  expect(document.querySelector(".bot-chat-name")?.textContent).toContain("Renamed");
  viki.client.close();
});

test("a Bot's chat with Home selected shows its Home and no Up next; a plain chat keeps Up next", async () => {
  const vaultApi = cardVault([NEEDS, LIVE, LATER]);
  const app = setup(vaultApi, [runOf(LIVE_REF, LIVE_RUN)]);
  await settled();
  expect(activity()).toBeNull();
  expect(app.container.querySelector(".rail-up-next")).not.toBeNull();
  await openBotChat();
  const home = within(activity() as HTMLElement);
  expect(home.getByText("Research")).toBeTruthy();
  expect(home.getByRole("button", { name: "Settings for Research" })).toBeTruthy();
  expect(home.getByRole("button", { name: "More for Research" })).toBeTruthy();
  expect(
    home.getByRole("button", { name: new RegExp(`^${t("bots.home.group.needs")}`) }),
  ).toBeTruthy();
  expect(
    home.getByRole("button", { name: new RegExp(`^${t("bots.home.group.working")}`) }),
  ).toBeTruthy();
  expect(
    home.getByRole("button", { name: new RegExp(`^${t("bots.home.group.planned")}`) }),
  ).toBeTruthy();
  expect(home.getByText(t("bots.activity.routines"))).toBeTruthy();
  expect(app.container.querySelector(".rail-up-next")).toBeNull();
});

/** A shared thread of the research Bot (the same shape as threadTabs.unit.test's `savedThread`). */
const THREAD = "77777777-7777-4777-8777-777777777777";
const savedThread: SavedBotThread = {
  thread_id: THREAD,
  workspace_id: FAKE_WORKSPACE_ID,
  revision: 1,
  created_at: STAMP,
  updated_at: STAMP,
  state: {
    title: "Plan the launch",
    phase: "idle",
    members: [{ key: BOT, bot_id: BOT, profile_id: PROFILE, session_id: SESSION, enabled: true }],
    messages: [],
  },
};

test("a shared thread tab in front of a Bot's chat shows Participants, not the Bot's Home, and hides global routines", async () => {
  // Wide enough to dock both rails, so the tab strip and the thread's tab are drawn.
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  // The window restores the Bot's chat and a thread tab behind it, as threadTabs.unit.test seeds.
  const withThread = openThread(openTab(singlePane(), SESSION), THREAD);
  if (!withThread) throw new Error("no room for the thread tab");
  sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(withThread, SESSION)));
  const app = setup(cardVault([NEEDS, LATER]), [], {
    threads: [savedThread],
    rest: fakeRest({ sessions: [sessionRow({ session_id: SESSION, title: "Research" })] }),
    tabs: {
      organization: {
        list: async () => [],
        patch: async () => {
          throw new Error("unused");
        },
        remove: async () => true,
      },
      sessionWindowsApi: { open: async () => {} },
    },
  });
  await settled();
  expect(activity()).not.toBeNull();
  expect(screen.queryByText("Participants")).toBeNull();

  await act(async () => fireEvent.click(document.getElementById("session-tab-b1") as HTMLElement));
  await settled();
  expect(screen.getByText("Participants")).toBeTruthy();
  expect(activity()).toBeNull();
  expect(app.container.querySelector(".rail-up-next")).toBeNull();
});

const OTHER = "00000000-0000-4000-8000-000000000009";

/** A background shell reported for `sessionId`, as the window receives it. */
let shellSeq = 0;
function shellFrame(sessionId: string): Envelope {
  shellSeq += 1;
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type: "background.changed",
    session_id: sessionId,
    seq: shellSeq,
    data: {
      agents: 0,
      shells: [
        {
          block_id: "toolu_01",
          description: "npm run dev",
          started_at: "2026-12-07T09:00:00.000Z",
        },
      ],
    },
  } as Envelope;
}
const chatHomeParts = (app: { container: HTMLElement }) => ({
  card: app.container.querySelector(".chat-home-card"),
  shell: app.container.querySelector(".chat-home-shell"),
  outline: app.container.querySelector(".chat-home-outline-row"),
});

test("a Bot's chat Home has no status card, Outline or shell row, with a shell running in another chat", async () => {
  const app = setup(cardVault([NEEDS]), [], {
    rest: fakeRest({
      sessions: [
        sessionRow({ session_id: OTHER, title: "Other chat" }),
        sessionRow({ session_id: SESSION, title: "Research" }),
      ],
    }),
  });
  await settled();
  // The plain chat in front first, so the shell is known to the window and listed on its Home.
  await act(async () =>
    fireEvent.click(app.container.querySelector(`.sess[data-session-id="${OTHER}"]`) as Element),
  );
  await settled();
  act(() => app.socket.receive(shellFrame(OTHER)));
  await settled();
  expect(chatHomeParts(app).card).not.toBeNull();
  expect(chatHomeParts(app).shell).not.toBeNull();

  await openBotChat();
  expect(activity()).not.toBeNull();
  expect(chatHomeParts(app)).toEqual({ card: null, shell: null, outline: null });
  expect(app.container.querySelector(".rail-agents")).toBeNull();
  expect(app.container.querySelector(".rail-up-next")).toBeNull();
});

test("a thread's Home has no status card, Outline or shell row, even with a shell in its chat", async () => {
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const withThread = openThread(openTab(singlePane(), SESSION), THREAD);
  if (!withThread) throw new Error("no room for the thread tab");
  sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(withThread, SESSION)));
  const app = setup(cardVault([NEEDS, LATER]), [], {
    threads: [savedThread],
    rest: fakeRest({ sessions: [sessionRow({ session_id: SESSION, title: "Research" })] }),
    tabs: {
      organization: {
        list: async () => [],
        patch: async () => {
          throw new Error("unused");
        },
        remove: async () => true,
      },
      sessionWindowsApi: { open: async () => {} },
    },
  });
  await settled();
  act(() => app.socket.receive(shellFrame(SESSION)));
  await settled();
  await act(async () => fireEvent.click(document.getElementById("session-tab-b1") as HTMLElement));
  await settled();
  expect(screen.getByText("Participants")).toBeTruthy();
  expect(chatHomeParts(app)).toEqual({ card: null, shell: null, outline: null });
  expect(app.container.querySelector(".rail-agents")).toBeNull();
  expect(app.container.querySelector(".rail-up-next")).toBeNull();
});

/** The vault reads a window makes from the moment `panel` is selected until a Bot's chat is in
 * front: the Kanban count's own plus, for Home, Home's. */
async function readsOpeningBotChat(panel: "Home" | "Work"): Promise<number> {
  const vaultApi = cardVault([NEEDS]);
  setup(vaultApi);
  await settled();
  await selectTab(panel);
  const before = reads(vaultApi);
  await openBotChat();
  const delta = reads(vaultApi) - before;
  expect(screen.getByRole("tab", { name: panel }).getAttribute("aria-selected")).toBe("true");
  expect(activity() === null).toBe(panel === "Work");
  cleanup();
  return delta;
}

test("Home reads the vault only while it is the selected sidebar panel of a Bot's chat", async () => {
  const work = await readsOpeningBotChat("Work");
  const home = await readsOpeningBotChat("Home");
  // The count's own reads are the same in both windows; only Home adds its own on top.
  expect(home).toBeGreaterThan(work);
});

test("a plain chat's sidebar panels read nothing", async () => {
  const vaultApi = cardVault([NEEDS]);
  setup(vaultApi);
  await settled();
  const before = reads(vaultApi);
  await selectTab("Work");
  await selectTab("Home");
  await selectTab("Work");
  expect(reads(vaultApi)).toBe(before);
});

test("the Kanban view's reads are its own and the count's, not a Home's", async () => {
  const vaultApi = cardVault([NEEDS]);
  setup(vaultApi);
  await settled();
  const before = reads(vaultApi);
  await act(async () => fireEvent.click(sidebar().getByRole("button", { name: /^Kanban/ })));
  await settled();
  // One read for KanbanView; the count, already holding this vault's cards, does not repeat.
  expect(reads(vaultApi) - before).toBe(1);
  expect(screen.queryByRole("region", { name: "Bot activity" })).toBeNull();
});

test("the Kanban view opened from a Bot's chat reads once and leaves no Home behind", async () => {
  const vaultApi = cardVault([NEEDS]);
  setup(vaultApi);
  await settled();
  await openBotChat();
  expect(activity()).not.toBeNull();
  const before = reads(vaultApi);
  await act(async () => fireEvent.click(sidebar().getByRole("button", { name: /^Kanban/ })));
  await settled();
  // Home unmounts with the chat view (`botHere` is null outside it); the only read is KanbanView's.
  expect(reads(vaultApi) - before).toBe(1);
  expect(activity()).toBeNull();
});

// App draws `KanbanNeedsCount` and `CardCheckRunner` as siblings; once they shared a React key and
// remounted each other in a loop, re-reading the vault on every turn.
test("the Kanban count and the Verifier launcher, side by side, share no key and read a bounded number of times", async () => {
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  const vaultApi = cardVault([{ ref: NEEDS_REF, title: "Check me", status: "review" }]);
  setup(vaultApi, [], { more: [verifier] });
  await settled();
  await settled();
  expect(errors.mock.calls.flat().join(" ")).not.toContain("same key");
  // Two reads when settled (the count's and the launcher's), with one to spare; a remount loop reads on every turn.
  expect(reads(vaultApi)).toBeLessThanOrEqual(3);
});

test("Decision launcher stays mounted alongside the Verifier when VIKI has started chats", async () => {
  const vaultApi = cardVault([]);
  const decisionApi = createFakeDecisionLoopApi();
  decisionApi.data.launcher.started = [LIVE_RUN];
  // A duplicate workspace key remounts the launcher when its started list updates App.
  // Hold any second read so that regression fails the count instead of looping in act().
  const read = vi
    .spyOn(decisionApi, "launcher")
    .mockResolvedValueOnce(decisionApi.data.launcher)
    .mockImplementation(() => new Promise<never>(() => {}));
  const open = vi.spyOn(decisionApi, "openLauncher");
  setup(vaultApi, [], {
    more: [verifier],
    decisionApi,
    rest: fakeRest({ sessions: [sessionRow({ session_id: LIVE_RUN, title: "Trip plan" })] }),
  });
  await settled();
  expect(read).toHaveBeenCalledTimes(1);
  expect(reads(vaultApi)).toBe(2); // Kanban count and the online Verifier.
  expect(screen.getByText("Started by VIKI")).toBeTruthy();
  const launcher = () => document.querySelectorAll("button.dloop-launcher");
  expect(launcher()).toHaveLength(1);
  const button = launcher().item(0);
  await act(async () => void fireEvent.click(button));
  await click("Close Decision");
  await settled();
  expect(launcher()).toHaveLength(1);
  expect(launcher().item(0)).toBe(button);
  expect(read).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledTimes(1);
});

test("a card waiting for the owner is a row under Needs you that opens Kanban, and any other is not", async () => {
  const cards = () => [
    ...globalThis.document.querySelectorAll<HTMLElement>('.live-now [data-kind="card"]'),
  ];
  const waiting = setup(cardVault([NEEDS, LATER]));
  await settled();
  expect(cards().map((row) => row.querySelector(".live-now-title")?.textContent)).toEqual([
    "Decide the plan",
  ]);
  expect(cards()[0]?.closest("[data-group]")?.getAttribute("data-group")).toBe("needs");
  const icon = () => sidebar().getByRole("button", { name: "Kanban" });
  expect(icon().textContent).toBe("");
  await act(async () =>
    fireEvent.click(cards()[0]?.querySelector(".live-now-open") as HTMLElement),
  );
  await settled();
  expect(icon().getAttribute("aria-current")).toBe("page");
  waiting.unmount();
  cleanup();

  setup(cardVault([LATER]));
  await settled();
  expect(cards()).toEqual([]);
});

test("In progress Open chat opens the run's session through App; a non-uuid shows none", async () => {
  const vaultApi = cardVault([LIVE, ODD]);
  const app = setup(vaultApi, [runOf(LIVE_REF, LIVE_RUN), runOf(ODD_REF, "not-a-session")]);
  await settled();
  await openBotChat();
  const home = within(activity() as HTMLElement);
  const buttons = home.getAllByRole("button", { name: t("kanban.card.open_chat") });
  expect(buttons).toHaveLength(1);
  await act(async () => fireEvent.click(buttons[0] as HTMLElement));
  await settled();
  expect(
    app.socket.sent.some(
      (message) => message.type === "session.open" && message.session_id === LIVE_RUN,
    ),
  ).toBe(true);
  expect(
    app.socket.sent.some(
      (message) => message.type === "session.open" && message.session_id === "not-a-session",
    ),
  ).toBe(false);
});

// A Bot's task thread is no Bot's main chat, so the app learns whose it is only from the thread
// listing, after the Bots list and the chat's binding. The session row names the Bot at once.
const TASK = "00000000-0000-4000-8000-000000000006";
const LOADING = () => t("bots.home.loading");
const plainHome = (app: { container: HTMLElement }) => ({
  betweenChats: app.container.querySelector(".between-chats"),
  upNext: app.container.querySelector(".rail-up-next"),
});

/** A restored task thread of the research Bot, its row naming the Bot, with the listing of the
 * Bot's threads (the last of the three reads) held until the test settles it. */
function setupTaskThread(rowOwner: boolean) {
  sessionStorage.setItem("viki.selected", TASK);
  let settle: { resolve: (value: BotThreads) => void; reject: (error: Error) => void };
  const listing = new Promise<BotThreads>((resolve, reject) => {
    settle = { resolve, reject };
  });
  const app = setup(cardVault([NEEDS]), [], {
    betweenChats: true,
    rest: fakeRest({
      sessions: [
        sessionRow({
          session_id: TASK,
          title: "Task",
          ...(rowOwner ? { bot_id: BOT, bot_role: "chat" as const } : {}),
        }),
      ],
    }),
    prepare: ({ bots, launch }) => {
      bots.threads = vi.fn(() => listing);
      vi.mocked(launch.inspect).mockImplementation((id) =>
        id === TASK || id === SESSION
          ? Promise.resolve(prepared)
          : Promise.reject(new ProfileLaunchApiError(404, "not_found")),
      );
    },
  });
  // The remembered selection is taken up once the window holds the session.
  act(() => app.viki.actions.openSession(TASK));
  // biome-ignore lint/style/noNonNullAssertion: assigned by the promise executor above
  return { app, settle: settle! };
}
const threadsOf = (listed: boolean): BotThreads => ({
  bot_id: BOT,
  has_more: false,
  threads: listed
    ? [
        {
          session_id: TASK,
          profile_revision: 1,
          created_at: STAMP,
          started: true,
          title: "Task",
          archived: false,
        },
      ]
    : [],
});

test("a Bot's task thread shows a loading line, not the plain Home, until its Bot is known", async () => {
  const { app, settle } = setupTaskThread(true);
  await settled();
  expect(activity()).toBeNull();
  expect(screen.getByText(LOADING())).toBeTruthy();
  expect(plainHome(app)).toEqual({ betweenChats: null, upNext: null });

  await act(async () => settle.resolve(threadsOf(true)));
  await settled();
  expect(activity()).not.toBeNull();
  expect(screen.queryByText(LOADING())).toBeNull();
  expect(plainHome(app).upNext).toBeNull();
});

test("a chat whose row names no Bot shows the plain Home at once, with no loading line", async () => {
  const { app } = setupTaskThread(false);
  await settled();
  expect(screen.queryByText(LOADING())).toBeNull();
  const home = plainHome(app);
  expect(home.betweenChats).not.toBeNull();
  expect(home.upNext).not.toBeNull();
});

test("a failed read ends the loading line and the plain Home shows", async () => {
  const { app, settle } = setupTaskThread(true);
  await settled();
  expect(screen.getByText(LOADING())).toBeTruthy();

  await act(async () => settle.reject(new Error("offline")));
  await settled();
  expect(screen.queryByText(LOADING())).toBeNull();
  expect(activity()).toBeNull();
  const home = plainHome(app);
  expect(home.betweenChats).not.toBeNull();
  expect(home.upNext).not.toBeNull();
});

test("a thread the Bot's listing does not hold ends the loading line too", async () => {
  const { app, settle } = setupTaskThread(true);
  await settled();
  expect(screen.getByText(LOADING())).toBeTruthy();

  await act(async () => settle.resolve(threadsOf(false)));
  await settled();
  expect(screen.queryByText(LOADING())).toBeNull();
  expect(plainHome(app).upNext).not.toBeNull();
});

// The Bots read behind that loading line: it can fail outright, and a chat switch while it is
// still held must neither show the old chat's Bot nor end the new chat's loading line.
const OTHER_TASK = "00000000-0000-4000-8000-000000000007";
const OTHER_BOT = "00000000-0000-4000-8000-000000000008";
const deferred = <T,>() => {
  let settle!: { resolve: (value: T) => void; reject: (error: Error) => void };
  const promise = new Promise<T>((resolve, reject) => {
    settle = { resolve, reject };
  });
  return { promise, ...settle };
};
type BotList = Awaited<ReturnType<BotsApi["list"]>>;
const listOf = (...bots: BotRow[]): BotList => ({
  bots,
  scheduler: { state: "running", attended: true, paused: false },
});

/** Two chats whose rows name a Bot, the first restored. `list.current` is the promise every
 * Bots read gets until the test swaps it, so each chat's run is held or failed on purpose. */
function setupTwoTaskThreads() {
  sessionStorage.setItem("viki.selected", TASK);
  const list = { current: deferred<BotList>().promise };
  const app = setup(cardVault([NEEDS]), [], {
    betweenChats: true,
    rest: fakeRest({
      sessions: [TASK, OTHER_TASK].map((session_id) =>
        sessionRow({
          session_id,
          title: session_id === TASK ? "Task one" : "Task two",
          bot_id: BOT,
          bot_role: "chat" as const,
        }),
      ),
    }),
    prepare: ({ bots, launch }) => {
      bots.list = vi.fn(() => list.current);
      vi.mocked(launch.inspect).mockImplementation((id) =>
        id === TASK || id === OTHER_TASK || id === SESSION
          ? Promise.resolve(prepared)
          : Promise.reject(new ProfileLaunchApiError(404, "not_found")),
      );
    },
  });
  act(() => app.viki.actions.openSession(TASK));
  return { app, list };
}

test("a failed Bots read ends the loading line and the plain Home shows", async () => {
  const { app, list } = setupTwoTaskThreads();
  const read = deferred<BotList>();
  list.current = read.promise;
  await settled();
  expect(screen.getByText(LOADING())).toBeTruthy();

  await act(async () => read.reject(new Error("offline")));
  await settled();
  expect(screen.queryByText(LOADING())).toBeNull();
  expect(activity()).toBeNull();
  expect(plainHome(app).upNext).not.toBeNull();
});

test("a chat switch while the first chat's Bots read is held keeps the old answer out of the new chat", async () => {
  const { list } = setupTwoTaskThreads();
  const first = deferred<BotList>();
  list.current = first.promise;
  await settled();
  expect(screen.getByText(LOADING())).toBeTruthy();

  const second = deferred<BotList>();
  list.current = second.promise;
  await act(async () => fireEvent.click(sidebar().getByText("Task two")));
  await settled();
  expect(screen.getByText(LOADING())).toBeTruthy();

  // The first chat's read lands late, naming that chat's own Bot: it must not show here.
  await act(async () =>
    first.resolve(listOf({ ...bot, bot_id: OTHER_BOT, chat_session_id: TASK })),
  );
  await settled();
  expect(screen.getByText(LOADING())).toBeTruthy();
  expect(activity()).toBeNull();

  await act(async () =>
    second.resolve(listOf({ ...bot, bot_id: BOT, chat_session_id: OTHER_TASK })),
  );
  await settled();
  expect(screen.queryByText(LOADING())).toBeNull();
  expect(activity()).not.toBeNull();
});

test("coming back to a chat that gave up starts its loading line again", async () => {
  const { list } = setupTwoTaskThreads();
  const gaveUp = deferred<BotList>();
  list.current = gaveUp.promise;
  await settled();
  await act(async () => gaveUp.reject(new Error("offline")));
  await settled();
  expect(screen.queryByText(LOADING())).toBeNull();

  list.current = deferred<BotList>().promise;
  await act(async () => fireEvent.click(sidebar().getByText("Task two")));
  await settled();
  expect(screen.getByText(LOADING())).toBeTruthy();

  list.current = deferred<BotList>().promise;
  await act(async () => fireEvent.click(sidebar().getByText("Task one")));
  await settled();
  expect(screen.getByText(LOADING())).toBeTruthy();
});
