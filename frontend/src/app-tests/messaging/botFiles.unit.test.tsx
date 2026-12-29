// The Files tab's "Written by <Bot>" section in App: which chats draw it, when it reads and what
// its chat button opens. The section's own rows and states are `RightRail/BotWrittenFiles.unit.test`.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { BotFiles, BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type { SavedBotThread } from "../../clients/messaging/botThreadGroups";
import {
  blankProfileDocument,
  type ProfileApi,
  type ProfileSummary,
} from "../../clients/profiles/profileApi";
import type {
  PreparedProfilePreview,
  ProfileLaunchApi,
} from "../../clients/profiles/profileLaunchApi";
import type { Envelope, EventMap } from "../../protocol";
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
const OTHER_CHAT = "00000000-0000-4000-8000-0000000000b1";
const THREAD = "77777777-7777-4777-8777-777777777777";
const STAMP = "2026-10-14T00:00:00.000Z";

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

/** One file written in another chat of the Bot, today so the day label is stable. */
const answer = (): BotFiles => ({
  bot_id: BOT,
  files: [
    {
      place: "folder",
      path: "src/report.py",
      folder: "code-wt",
      at: new Date().toISOString(),
      session_id: OTHER_CHAT,
      title: "Fix the report",
      writes: 1,
    },
  ],
  state: "ready",
  reason: "",
  agents: [],
  scanned: 1,
  total: 1,
});

/** A shared thread of the Bot (the same shape as botHome.unit.test's `savedThread`). */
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

/** A vault that holds no cards: Home reads it, the count reads it, nothing else does. */
const emptyVault = (): VaultApi =>
  ({
    entries: vi.fn().mockResolvedValue({
      entries: [],
      partial: false,
      partial_reasons: [],
      omitted: 0,
    }),
    metadata: vi.fn(() => new Promise<never>(() => {})),
    note: vi.fn(() => new Promise<never>(() => {})),
    backlinks: vi.fn(() => new Promise<never>(() => {})),
    history: vi.fn(() => new Promise<never>(() => {})),
    bookmarks: vi.fn().mockResolvedValue({ bookmarks: [] }),
  }) as unknown as VaultApi;

async function settled() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

interface SetupOptions {
  /** The Bot row, e.g. one that belongs to another vault. */
  row?: BotRow;
  rest?: AppProps["rest"];
  tabs?: Pick<AppProps, "organization" | "sessionWindowsApi">;
}

function setup(options: SetupOptions = {}) {
  const row = options.row ?? bot;
  const files = vi.fn<(botId: string, signal?: AbortSignal) => Promise<BotFiles>>(() =>
    Promise.resolve(answer()),
  );
  const bots = {
    groups: vi.fn().mockResolvedValue({ threads: [savedThread] }),
    removeGroup: vi.fn().mockResolvedValue(undefined),
    threads: vi.fn().mockResolvedValue({ bot_id: BOT, threads: [], has_more: false }),
    list: vi.fn().mockResolvedValue({
      bots: [row],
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
    files,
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
    inspect: vi.fn().mockResolvedValue(prepared),
  };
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
  const { viki, socket } = fakeViki();
  const props: AppProps = {
    viki,
    rest: options.rest ?? fakeRest(),
    durable: fakeDurable(),
    shell,
    botsApi: bots,
    profileApi: profiles,
    profileLaunchApi: launch,
    vaultApi: emptyVault(),
    ...options.tabs,
  };
  const view = render(<App {...props} />);
  act(() => socket.open());
  return { files, socket, ...view };
}

async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}
async function selectTab(name: "Home" | "Files") {
  await act(async () => {
    fireEvent.click(screen.getByRole("tab", { name }));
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
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: "Manage Bots" }));
  });
  await click("Research");
  await click("Open conversation");
  await settled();
}
const heading = () => screen.queryByText("Written by Research");

/** The frames of a turn's start (liveTurn "running") or its finish ("idle"), one render each. */
async function turn(socket: { receive: (m: unknown) => void }, step: "started" | "done") {
  const frame = <K extends keyof EventMap>(seq: number, type: K, data: EventMap[K]): Envelope =>
    ({
      v: 2,
      generation: GENERATION,
      request_id: "",
      type,
      session_id: SESSION,
      seq,
      data,
    }) as Envelope;
  act(() =>
    socket.receive(
      step === "started"
        ? frame(2, "turn.started", { turn_id: "t1" })
        : frame(3, "turn.done", {
            status: "success",
            usage: {
              input_tokens: 0,
              output_tokens: 0,
              cache_read_tokens: 0,
              cache_creation_tokens: 0,
            },
            context_percent: null,
            duration_ms: 10,
          }),
    ),
  );
  await settled();
}

test("a Bot's chat with Home selected reads no written files; selecting Files reads once and draws the section", async () => {
  const app = setup();
  await settled();
  await openBotChat();
  expect(app.files).not.toHaveBeenCalled();
  expect(screen.getByRole("tab", { name: "Home" }).getAttribute("aria-selected")).toBe("true");

  await selectTab("Files");
  expect(app.files).toHaveBeenCalledTimes(1);
  expect(app.files).toHaveBeenLastCalledWith(BOT, expect.any(AbortSignal));
  expect(heading()).not.toBeNull();
  expect(screen.getByText("report.py")).toBeTruthy();

  // Leaving Files stops reads: nothing more is read while Home is selected.
  await selectTab("Home");
  expect(app.files).toHaveBeenCalledTimes(1);
});

test("Files names Codex when the Bot's Codex chats were left out", async () => {
  const app = setup();
  app.files.mockResolvedValue({
    ...answer(),
    state: "partial",
    reason: "agent_chats",
    agents: ["codex"],
  });
  await settled();
  await openBotChat();
  await selectTab("Files");
  expect(screen.getByText("report.py")).toBeTruthy();
  expect(screen.getByText("Files written in Codex chats are not listed.")).toBeTruthy();
});

test("history that lands after Files is selected adds no read; only a live turn does", async () => {
  const app = setup();
  await settled();
  await openBotChat();
  await selectTab("Files");
  expect(app.files).toHaveBeenCalledTimes(1);

  // A finished turn prepended by a history page is old news: nothing new was written.
  const more = app.socket.sent.find(
    (item) => item.type === "history.more" && item.session_id === SESSION,
  ) as { generation: string; request_id: string } | undefined;
  if (!more) throw new Error("the chat asked for no history");
  act(() =>
    app.socket.receive({
      v: 2,
      generation: more.generation,
      request_id: more.request_id,
      type: "history.page",
      session_id: SESSION,
      seq: 1,
      data: {
        events: [
          { type: "user.message", data: { text: "an earlier prompt", command: "", at: "" } },
          {
            type: "turn.done",
            data: {
              status: "success",
              usage: {
                input_tokens: 0,
                output_tokens: 0,
                cache_read_tokens: 0,
                cache_creation_tokens: 0,
              },
              context_percent: null,
              duration_ms: 1,
            },
          },
        ],
        next_before_uuid: null,
      },
    }),
  );
  await settled();
  expect(app.files).toHaveBeenCalledTimes(1);
});

test("a plain chat in front reads nothing and draws no section", async () => {
  const app = setup();
  await settled();
  await selectTab("Files");
  expect(app.files).not.toHaveBeenCalled();
  expect(heading()).toBeNull();
  expect(screen.getByText("No files in this chat yet.")).toBeTruthy();
});

test("a thread tab in front reads nothing and draws no section", async () => {
  // Wide enough to dock both rails, so the tab strip and the thread's tab are drawn.
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const withThread = openThread(openTab(singlePane(), SESSION), THREAD);
  if (!withThread) throw new Error("no room for the thread tab");
  sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(withThread, SESSION)));
  const app = setup({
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
  await act(async () => fireEvent.click(document.getElementById("session-tab-b1") as HTMLElement));
  await settled();
  expect(screen.getByText("Participants")).toBeTruthy();
  await selectTab("Files");
  expect(app.files).not.toHaveBeenCalled();
  expect(heading()).toBeNull();
});

test("a Bot of another vault gets no section and no read", async () => {
  // The Bots page would not offer a Bot of another vault, so the window restores its chat.
  sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(singlePane(), SESSION)));
  const app = setup({
    row: {
      ...bot,
      workspace_id: "w-other",
      workspace: { name: "Other", policy: "ordinary", active: false },
    },
    rest: fakeRest({ sessions: [sessionRow({ session_id: SESSION, title: "Research" })] }),
  });
  await settled();
  // The Bot is recognised (its Home is drawn), so the missing section is the vault test's doing.
  expect(screen.getByRole("region", { name: "Bot activity" })).toBeTruthy();
  await selectTab("Files");
  expect(app.files).not.toHaveBeenCalled();
  expect(heading()).toBeNull();
});

test("only a finished turn reads again while Files stays selected, and that read aborts the earlier one", async () => {
  const app = setup();
  await settled();
  await openBotChat();
  await selectTab("Files");
  expect(app.files).toHaveBeenCalledTimes(1);
  const first = app.files.mock.calls[0]?.[1] as AbortSignal;
  expect(first.aborted).toBe(false);

  // A reply that has only started has written nothing new, and its transcript is being appended
  // to: a scan now would cost a read and could count the chat in front as unreadable.
  await turn(app.socket, "started");
  expect(app.files).toHaveBeenCalledTimes(1);
  expect(first.aborted).toBe(false);

  await turn(app.socket, "done");
  expect(app.files).toHaveBeenCalledTimes(2);
  expect(first.aborted).toBe(true);
  const second = app.files.mock.calls[1]?.[1] as AbortSignal;
  expect(second.aborted).toBe(false);
});

test("a chat button in the section opens that chat through App's guarded path", async () => {
  const app = setup();
  await settled();
  await openBotChat();
  await selectTab("Files");
  const section = within(heading()?.closest("section") as HTMLElement);
  await act(async () => fireEvent.click(section.getByRole("button", { name: "Fix the report" })));
  await settled();
  expect(
    app.socket.sent.some(
      (message) => message.type === "session.open" && message.session_id === OTHER_CHAT,
    ),
  ).toBe(true);
});
