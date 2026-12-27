/**
 * The left rail's Bots section as App wires it: the list reads, opening a Bot's main chat, chat rows,
 * the "+" menu, the retired Bots and Agents icons and the right rail without the old team strip.
 * The section's own drawing is pinned in `components/LeftRail/BotsSection.unit.test.tsx`.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { RoutinesApi } from "../../clients/automation/routinesApi";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import { blankProfileDocument, type ProfileApi } from "../../clients/profiles/profileApi";
import type {
  PreparedProfilePreview,
  ProfileLaunchApi,
} from "../../clients/profiles/profileLaunchApi";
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
  vi.restoreAllMocks();
  vi.useRealTimers();
});

const BOT = "00000000-0000-4000-8000-000000000001";
const PROFILE = "00000000-0000-4000-8000-000000000002";
const SESSION = "00000000-0000-4000-8000-000000000003";
const SECOND = "00000000-0000-4000-8000-000000000004";
const SECOND_PROFILE = "00000000-0000-4000-8000-000000000008";
const OUTSIDER = "00000000-0000-4000-8000-000000000009";
const OTHER_VAULT = "99999999-9999-4999-8999-999999999999";
const CHAT = "00000000-0000-4000-8000-000000000011";
const OLD_ONE = "00000000-0000-4000-8000-000000000012";
const OLD_TWO = "00000000-0000-4000-8000-000000000013";
const PLAIN = "00000000-0000-4000-8000-000000000014";
const STAMP = "2026-10-14T00:00:00.000Z";
const SCHEDULER = { state: "running", attended: true, paused: false } as const;

const document = blankProfileDocument();
document.identity.name = "Planner";
document.identity.purpose = "Review tasks";
const planner: BotRow = {
  bot_id: BOT,
  profile_id: PROFILE,
  workspace_id: FAKE_WORKSPACE_ID,
  chat_session_id: SESSION,
  state_revision: 1,
  created_at: STAMP,
  updated_at: STAMP,
  profile: { revision: 1, archived: false, identity: document.identity },
  workspace: { name: "My notes", policy: "ordinary", active: true },
  chat: { profile_revision: 1, started: false, archived: false },
  routine_ids: [],
  delivery: { enabled: false, available: false, reason: "not_connected" },
  latest_delivery: null,
};
const named = (name: string) => ({ ...document.identity, name });
const profileOf = (identity: typeof document.identity) => ({
  revision: 1,
  archived: false,
  identity,
});
const researcher: BotRow = {
  ...planner,
  bot_id: SECOND,
  profile_id: SECOND_PROFILE,
  chat_session_id: SECOND,
  profile: profileOf(named("Researcher")),
};
const outsider: BotRow = {
  ...planner,
  bot_id: OUTSIDER,
  profile_id: OUTSIDER,
  chat_session_id: OUTSIDER,
  workspace_id: OTHER_VAULT,
  profile: profileOf(named("Outsider")),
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
  generation: "00000000-0000-4000-8000-000000000005",
  workspace_id: FAKE_WORKSPACE_ID,
  workspace_revision: 1,
  policy: "ordinary",
  policy_revision: 1,
  settings_revision: 0,
  runtime: "claude",
  capability_key: "a".repeat(64),
  draft: { key: SESSION, revision: 0, text: "", saved_at: null, attachments: [] },
  identity: { ...document.identity, profile_revision: 1 },
  started: false,
};

async function settled() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}
const recently = (minutesAgo = 1) => new Date(Date.now() - minutesAgo * 60_000).toISOString();
const daysAgo = (days: number) => recently(days * 24 * 60);

type Hook = { memoizedState: unknown; next: Hook | null };
type Fiber = { memoizedState: Hook | null; child: Fiber | null; sibling: Fiber | null };
type RefreshableShellStore = {
  refreshCapabilities(): Promise<void>;
  refreshWorkspaces(): Promise<void>;
};
/** The mounted App's ShellStore, found through its fibers, so a test can change the capabilities. */
function mountedShellStore(container: HTMLElement): RefreshableShellStore {
  const seen = new Set<Fiber>();
  function find(fiber: Fiber | null): RefreshableShellStore | null {
    if (!fiber || seen.has(fiber)) return null;
    seen.add(fiber);
    for (let hook = fiber.memoizedState; hook; hook = hook.next) {
      const value = hook.memoizedState;
      if (
        value &&
        typeof value === "object" &&
        "refreshCapabilities" in value &&
        typeof value.refreshCapabilities === "function" &&
        "refreshWorkspaces" in value
      )
        return value as RefreshableShellStore;
    }
    return find(fiber.child) ?? find(fiber.sibling);
  }
  const root = container as unknown as Record<string, unknown>;
  const key = Object.keys(root).find((name) => name.startsWith("__reactContainer$"));
  const store = find(key ? (root[key] as Fiber) : null);
  if (!store) throw new Error("The mounted App has no ShellStore");
  return store;
}

interface Options {
  /** False: the active workspace is a folder, not a persistent vault. */
  persistent?: boolean;
  agent?: "claude" | "codex";
  bots?: BotRow[];
  rows?: ReturnType<typeof sessionRow>[];
  over?: Partial<AppProps>;
}
function setup({
  bots = [planner, researcher],
  rows = [],
  over = {},
  persistent = true,
  agent = "claude",
}: Options = {}) {
  const held = { bots, rows };
  const botsApi = {
    groups: vi.fn().mockResolvedValue({ threads: [] }),
    removeGroup: vi.fn(),
    threads: vi.fn().mockResolvedValue({ bot_id: BOT, threads: [], has_more: false }),
    list: vi.fn(async () => ({ bots: held.bots, scheduler: SCHEDULER })),
    get: vi.fn().mockImplementation((id) =>
      Promise.resolve({
        bot: held.bots.find((row) => row.bot_id === id) ?? planner,
        chat_status: { state: "prepared", blockers: [] },
      }),
    ),
    create: vi.fn(),
    chat: vi.fn().mockResolvedValue({ bot_id: BOT, state_revision: 1, preview: prepared }),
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
    inspect: vi.fn().mockImplementation((id) => Promise.resolve({ ...prepared, session_id: id })),
  };
  const workspace = workspaceFixture({ policy: "ordinary", persistent });
  const shell = fakeShellApi({
    settings: settingsFixture({ "onboarding.completed": true, "chat.default_agent": agent }),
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
  const rest = fakeRest();
  rest.sessions = async () => ({ sessions: held.rows, state: "ready", reason: "", omitted: 0 });
  const { viki, socket } = fakeViki();
  const props: AppProps = {
    viki,
    rest,
    durable: fakeDurable(),
    shell,
    botsApi,
    profileApi: profiles,
    profileLaunchApi: launch,
    ...over,
  };
  const view = render(<App {...props} />);
  act(() => socket.open());
  return { bots: botsApi, profiles, held, shell, socket, ...view };
}

const section = () => within(screen.getByRole("region", { name: "Bots and their chats" }));
const sidebar = () => within(screen.getByRole("navigation", { name: "Navigation and sessions" }));
const clickIn = async (scope: ReturnType<typeof within>, name: string | RegExp) => {
  await act(async () => {
    fireEvent.click(scope.getByRole("button", { name }));
  });
  await settled();
};
const unfold = (bot: string) => clickIn(section(), `${bot} chats`);
const openBot = (bot: string) => clickIn(section(), `Open ${bot}`);
const botsPage = () => screen.queryByRole("heading", { level: 1, name: "Bots" });
const opened = (socket: { sent: Record<string, unknown>[] }, id: string) =>
  socket.sent.some(
    (message) =>
      message.type === "session.open" &&
      message.session_id === id &&
      message.existing_only === true,
  );
async function menu(item: string) {
  const trigger = screen.getByRole("button", { name: "Add or manage Bots" });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  await settled();
  const entry = screen.getByRole("menuitem", { name: item });
  await act(async () => {
    fireEvent.click(entry);
  });
  await settled();
}
const botRow = (id: string, over: Partial<ReturnType<typeof sessionRow>> = {}) =>
  sessionRow({
    session_id: id,
    title: `Chat ${id.slice(-2)}`,
    modified: recently(),
    bot: true,
    bot_id: BOT,
    bot_role: "chat",
    ...over,
  });
function deferredChat(app: ReturnType<typeof setup>) {
  let resolve!: (preview: PreparedProfilePreview) => void;
  let reject!: (error: Error) => void;
  app.bots.chat.mockImplementation(
    () =>
      new Promise((done, fail) => {
        resolve = (preview) => done({ bot_id: BOT, state_revision: 1, preview });
        reject = fail;
      }),
  );
  return {
    resolve: (preview = prepared) => resolve(preview),
    reject: () => reject(new Error("no")),
  };
}

test("the section lists the active vault's Bots in roster order and leaves another vault's out", async () => {
  setup({ bots: [planner, researcher, outsider] });
  await settled();
  const names = section()
    .getAllByRole("button", { name: /^Open / })
    .map((button) => button.getAttribute("aria-label"));
  expect(names).toEqual(["Open Planner", "Open Researcher"]);
  expect(section().queryByRole("button", { name: "Open Outsider" })).toBeNull();
});

test("a Bot click with its main chat held opens it with no chat request", async () => {
  const app = setup();
  await settled();
  await openBot("Planner");
  expect(app.bots.chat).toHaveBeenCalledTimes(1);
  await menu("Manage Bots");
  expect(botsPage()).toBeTruthy();
  sessionStorage.removeItem("viki.selected");
  await openBot("Planner");
  expect(app.bots.chat).toHaveBeenCalledTimes(1);
  expect(botsPage()).toBeNull();
  expect(sessionStorage.getItem("viki.selected")).toBe(SESSION);
});

test("a Bot click with its main chat not held asks once, then opens it as a tab without a turn", async () => {
  const app = setup();
  await settled();
  await openBot("Planner");
  expect(app.bots.chat).toHaveBeenCalledExactlyOnceWith(planner, expect.any(AbortSignal));
  expect(opened(app.socket, SESSION)).toBe(true);
  expect(sessionStorage.getItem("viki.selected")).toBe(SESSION);
  expect(
    app.socket.sent.some(
      (message) => message.type === "turn.send" || message.type === "session.new",
    ),
  ).toBe(false);
  expect(botsPage()).toBeNull();
});

test("a Bot whose main chat was never started opens the same way", async () => {
  const fresh = { ...researcher, chat: { ...researcher.chat, started: false } };
  const app = setup({ bots: [planner, fresh] });
  app.bots.chat.mockResolvedValue({
    bot_id: SECOND,
    state_revision: 1,
    preview: { ...prepared, session_id: SECOND, profile_id: SECOND_PROFILE, started: false },
  });
  await settled();
  await openBot("Researcher");
  expect(app.bots.chat).toHaveBeenCalledExactlyOnceWith(fresh, expect.any(AbortSignal));
  expect(opened(app.socket, SECOND)).toBe(true);
  expect(botsPage()).toBeNull();
});

test.each([
  ["another vault", { workspace_id: OTHER_VAULT }],
  ["another session", { session_id: CHAT }],
  ["another profile", { profile_id: SECOND_PROFILE }],
])("a preview for %s opens the Bots page at that Bot", async (_label, change) => {
  const app = setup();
  app.bots.chat.mockResolvedValue({
    bot_id: BOT,
    state_revision: 1,
    preview: { ...prepared, ...change },
  });
  await settled();
  await openBot("Planner");
  expect(botsPage()).toBeTruthy();
  expect(sessionStorage.getItem("viki.bot")).toBe(BOT);
  expect(opened(app.socket, SESSION)).toBe(false);
});

test("a rejected chat request opens the Bots page at that Bot", async () => {
  const app = setup();
  app.bots.chat.mockRejectedValue(new Error("unavailable"));
  await settled();
  await openBot("Planner");
  expect(botsPage()).toBeTruthy();
  expect(sessionStorage.getItem("viki.bot")).toBe(BOT);
  expect(opened(app.socket, SESSION)).toBe(false);
});

test("a second click during the request makes no second request", async () => {
  const app = setup();
  const request = deferredChat(app);
  await settled();
  await openBot("Planner");
  await openBot("Planner");
  expect(app.bots.chat).toHaveBeenCalledTimes(1);
  await act(async () => request.resolve());
  await settled();
  expect(opened(app.socket, SESSION)).toBe(true);
  expect(app.bots.chat).toHaveBeenCalledTimes(1);
});

test("an answer that arrives after the selection changed is dropped", async () => {
  const app = setup({ rows: [botRow(CHAT, { bot_id: SECOND })] });
  const request = deferredChat(app);
  await settled();
  await openBot("Planner");
  await unfold("Researcher");
  await clickIn(section(), /Chat 11/);
  expect(sessionStorage.getItem("viki.selected")).toBe(CHAT);
  await act(async () => request.resolve());
  await settled();
  expect(sessionStorage.getItem("viki.selected")).toBe(CHAT);
  expect(opened(app.socket, SESSION)).toBe(false);
  expect(botsPage()).toBeNull();
});

test.each(["answer", "failure"] as const)(
  "a Bot chat request whose %s arrives after the user opened Settings leaves them there",
  async (outcome) => {
    const app = setup();
    const request = deferredChat(app);
    await settled();
    await openBot("Planner");
    fireEvent.keyDown(window, { key: ",", ctrlKey: true });
    await settled();
    const view = () => JSON.parse(sessionStorage.getItem("viki.view") ?? "{}").view;
    expect(view()).toBe("settings");
    await act(async () => (outcome === "answer" ? request.resolve() : request.reject()));
    await settled();
    expect(view()).toBe("settings");
    expect(opened(app.socket, SESSION)).toBe(false);
  },
);

test("a Bot chat answer that arrives after the user picked another draft is dropped", async () => {
  // A new chat for the other agent waits as a draft, so no chat is selected before or after.
  const app = setup({ agent: "codex" });
  const request = deferredChat(app);
  await settled();
  await openBot("Planner");
  await act(async () => {
    fireEvent.click(screen.getByText("New session"));
  });
  await settled();
  await act(async () => request.resolve());
  await settled();
  expect(sessionStorage.getItem("viki.selected")).toBeNull();
  expect(opened(app.socket, SESSION)).toBe(false);
});

test("a chat row opens that chat, and a dimmed row opens the Bots page at its Bot", async () => {
  const archived = { ...researcher, chat: { profile_revision: 1, started: true, archived: true } };
  const app = setup({ bots: [planner, archived], rows: [botRow(CHAT)] });
  await settled();
  await unfold("Planner");
  await clickIn(section(), /Chat 11/);
  expect(opened(app.socket, CHAT)).toBe(true);
  expect(sessionStorage.getItem("viki.selected")).toBe(CHAT);
  await unfold("Researcher");
  const dimmed = section()
    .getAllByRole("button", { name: /Main chat/ })
    .find((button) => button.hasAttribute("data-blocked"));
  if (!dimmed) throw new Error("The archived main chat is not dimmed");
  await act(async () => {
    fireEvent.click(dimmed);
  });
  await settled();
  expect(botsPage()).toBeTruthy();
  expect(sessionStorage.getItem("viki.bot")).toBe(SECOND);
});

test("unfolding a Bot, its older rows and the section makes no Bots request", async () => {
  const rows = [
    botRow(OLD_ONE, { modified: daysAgo(3) }),
    botRow(OLD_TWO, { modified: daysAgo(4) }),
  ];
  const app = setup({ rows });
  await settled();
  const reads = app.bots.list.mock.calls.length;
  await unfold("Planner");
  await clickIn(section(), "Show 2 older");
  await clickIn(section(), "Hide older");
  await clickIn(section(), /^Bots/);
  expect(section().queryByRole("button", { name: "Open Planner" })).toBeNull();
  await clickIn(section(), /^Bots/);
  await unfold("Planner");
  expect(section().getByRole("button", { name: "Open Planner" })).toBeTruthy();
  expect(app.bots.list.mock.calls.length).toBe(reads);
  for (const call of [app.bots.chat, app.bots.get, app.bots.threads])
    expect(call).not.toHaveBeenCalled();
});

test("the list is read on mount, focus, a vault change and a Bot-owned row change, and on a visible timer", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const app = setup();
  await settled();
  // The Bot threads store reads the list once itself when the vault is known; every other read
  // here is the rail's own, one per trigger.
  const reads = () => app.bots.list.mock.calls.length;
  expect(reads()).toBe(1 + 1);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await settled();
  expect(reads()).toBe(2 + 1);
  const original = app.shell.data.capabilities;
  const active = original.workspace.active;
  if (!active) throw new Error("The fixture has no active workspace");
  // Another vault, listed, turns active: a vault change that still has a vault to read. The Bot
  // threads store reads the list for the new vault too, so the change costs two reads.
  const listing = app.shell.data.workspaces;
  const first = listing.workspaces[0];
  if (!first) throw new Error("The fixture has no workspace");
  app.shell.data.workspaces = {
    ...listing,
    workspaces: [...listing.workspaces, { ...first, workspace_id: SECOND, name: "Other" }],
  };
  app.shell.data.capabilities = {
    ...original,
    workspace: { ...original.workspace, active: { ...active, id: SECOND, name: "Other" } },
  };
  const store = mountedShellStore(app.container);
  await act(async () => store.refreshWorkspaces());
  await act(async () => store.refreshCapabilities());
  await settled();
  expect(reads()).toBe(3 + 2);
  const poll = async () => {
    await act(async () => {
      vi.advanceTimersByTime(60_000);
    });
    await settled();
  };
  // Twice a minute while visible, plus an extra read when a Bot owner changes.
  const plain = sessionRow({ session_id: PLAIN, title: "Plain", modified: recently() });
  app.held.rows = [plain];
  await poll();
  expect(reads()).toBe(7);
  app.held.rows = [plain, botRow(CHAT)];
  await poll();
  expect(reads()).toBe(10);
  app.held.rows = [{ ...plain, title: "Plain, renamed" }, botRow(CHAT)];
  await poll();
  expect(reads()).toBe(12);
  app.held.rows = [plain, botRow(CHAT, { bot_id: SECOND })];
  await poll();
  expect(reads()).toBe(15);
  await act(async () => {
    vi.advanceTimersByTime(600_000);
  });
  await settled();
  expect(reads()).toBe(35);
});

test("with 64 Bots each trigger is still one request", async () => {
  const many = Array.from({ length: 64 }, (_, index) => ({
    ...planner,
    bot_id: `00000000-0000-4000-8000-0000000001${String(index).padStart(2, "0")}`,
    profile_id: `00000000-0000-4000-8000-0000000002${String(index).padStart(2, "0")}`,
    chat_session_id: `00000000-0000-4000-8000-0000000003${String(index).padStart(2, "0")}`,
    profile: profileOf(named(`Bot ${index + 1}`)),
  }));
  const app = setup({ bots: many });
  await settled();
  // One read by the rail and one by the Bot threads store, whatever the number of Bots.
  expect(app.bots.list).toHaveBeenCalledTimes(1 + 1);
  expect(section().getAllByRole("button", { name: /^Open Bot / })).toHaveLength(64);
  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  await settled();
  expect(app.bots.list).toHaveBeenCalledTimes(2 + 1);
});

test("the icon row has no Bots, Agents or Bot threads icon", async () => {
  setup();
  await settled();
  const icons = within(screen.getByRole("navigation", { name: "Destinations" }));
  expect(icons.queryByRole("button", { name: "Bots" })).toBeNull();
  expect(icons.queryByRole("button", { name: "Agents" })).toBeNull();
  expect(icons.queryByRole("button", { name: "Bot threads" })).toBeNull();
});

test("Manage Bots in the + menu opens the Bots page", async () => {
  setup();
  await settled();
  await menu("Manage Bots");
  expect(botsPage()).toBeTruthy();
  expect(screen.queryByRole("region", { name: "New Bot" })).toBeNull();
});

test("New Bot in the + menu opens the Bots page with its form, once per request", async () => {
  setup();
  await settled();
  await menu("New Bot");
  expect(botsPage()).toBeTruthy();
  expect(screen.getByRole("region", { name: "New Bot" })).toBeTruthy();
  await clickIn(within(screen.getByRole("region", { name: "New Bot" })), "Cancel");
  expect(screen.queryByRole("region", { name: "New Bot" })).toBeNull();
  await clickIn(sidebar(), "Chat");
  expect(botsPage()).toBeNull();
  await menu("Manage Bots");
  expect(botsPage()).toBeTruthy();
  expect(screen.queryByRole("region", { name: "New Bot" })).toBeNull();
  await menu("New Bot");
  expect(screen.getByRole("region", { name: "New Bot" })).toBeTruthy();
});

test("a Bot keeps Needs you and omits the global agents list", async () => {
  const app = setup();
  await settled();
  await openBot("Planner");
  const generation = prepared.generation ?? GENERATION;
  app.socket.synchronize(SESSION, generation);
  await act(async () =>
    app.socket.receive({
      v: 2,
      type: "question.asked",
      session_id: SESSION,
      generation,
      request_id: "",
      seq: 2,
      data: {
        tool_use_id: "ask-choice",
        questions: [
          {
            header: "Destination",
            question: "Where should it go?",
            options: [{ label: "Archive", description: "Keep the note" }],
            multi_select: false,
          },
        ],
      },
    }),
  );
  await settled();
  expect(app.container.querySelector(".rail-team")).toBeNull();
  expect(app.container.querySelector(".needs-you")).toBeTruthy();
  expect(app.container.querySelector(".rail-agents")).toBeNull();
});

test("the dated list holds no Bot chat, and folding Chats hides it and brings it back", async () => {
  setup({
    rows: [
      botRow(CHAT),
      sessionRow({ session_id: PLAIN, title: "Plain talk", modified: recently() }),
    ],
  });
  await settled();
  const sessions = () =>
    within(sidebar().getByText("Plain talk").closest(".rail-sessions") as HTMLElement);
  expect(sessions().getByText("Plain talk")).toBeTruthy();
  const dated = (document: Document) =>
    document.querySelectorAll(".rail-sessions .sess-row, .rail-sessions [data-session-id]");
  expect(
    [...dated(window.document)].some(
      (row) => row.textContent?.includes("Chat 11") && !row.closest(".rail-bots"),
    ),
  ).toBe(false);
  await clickIn(sidebar(), "Chats");
  expect(sidebar().queryByText("Plain talk")).toBeNull();
  expect(sidebar().getByRole("button", { name: "Chats" }).getAttribute("aria-expanded")).toBe(
    "false",
  );
  await clickIn(sidebar(), "Chats");
  expect(sidebar().getByText("Plain talk")).toBeTruthy();
});

test("a held Bot chat that no row names yet shows under its Bot", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const app = setup({ rows: [botRow(CHAT, { title: "Plan the week" })] });
  // The header's Bot lookup finds this chat among the Bot's threads, which names its Bot.
  app.bots.threads.mockResolvedValue({
    bot_id: BOT,
    threads: [{ session_id: CHAT }] as never,
    has_more: false,
  });
  await settled();
  await unfold("Planner");
  await clickIn(section(), /Plan the week/);
  const generation = prepared.generation ?? GENERATION;
  app.socket.synchronize(CHAT, generation);
  await act(async () =>
    app.socket.receive({
      v: 2,
      type: "user.message",
      session_id: CHAT,
      generation,
      request_id: "",
      seq: 1,
      data: { text: "Plan the week", command: "", at: STAMP },
    }),
  );
  await settled();
  // The next rows poll no longer names the chat: only the held view does.
  app.held.rows = [];
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  await settled();
  const chats = [
    ...screen
      .getByRole("region", { name: "Bots and their chats" })
      .querySelectorAll(".rail-bot-chat"),
  ];
  expect(chats).toHaveLength(2);
  const held = chats.find((row) => row.getAttribute("aria-current") === "true");
  expect(held?.querySelector(".rail-bot-chat-title")?.textContent).not.toBe("Main chat");
  expect(held?.querySelector(".state-mark")?.getAttribute("data-state")).toBe("working");
});

const newcomer: BotRow = {
  ...planner,
  bot_id: "00000000-0000-4000-8000-000000000021",
  profile_id: "00000000-0000-4000-8000-000000000022",
  chat_session_id: "00000000-0000-4000-8000-000000000023",
  profile: profileOf(named("Newcomer")),
};

test("opening the Bots page and selecting a Bot there adds the page's own read and no rail read", async () => {
  const app = setup();
  await settled();
  const mounted = app.bots.list.mock.calls.length;
  await menu("Manage Bots");
  expect(app.bots.list.mock.calls.length - mounted).toBe(1);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Planner" }));
  });
  await settled();
  expect(app.bots.list.mock.calls.length - mounted).toBe(1);
});

test("a changed list reaches the Bot rail on focus", async () => {
  const app = setup();
  await settled();
  await menu("Manage Bots");
  expect(section().queryByRole("button", { name: "Open Newcomer" })).toBeNull();
  const refresh = async () => {
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
    });
    await settled();
  };
  const before = app.bots.list.mock.calls.length;
  // An unchanged list is the page's read alone.
  await refresh();
  expect(app.bots.list.mock.calls.length - before).toBe(1);
  // A new Bot is the page's read and one by the rail.
  app.held.bots = [planner, researcher, newcomer];
  await refresh();
  expect(section().getByRole("button", { name: "Open Newcomer" })).toBeTruthy();
  expect(app.bots.list.mock.calls.length - before).toBe(3);
});

test("the visible Bots page supplies updates without duplicate rail polling", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const app = setup();
  await settled();
  await menu("Manage Bots");
  app.held.bots = [planner, researcher, newcomer];
  const reads = app.bots.list.mock.calls.length;
  await act(async () => {
    vi.advanceTimersByTime(30_000);
  });
  await settled();
  expect(section().getByRole("button", { name: "Open Newcomer" })).toBeTruthy();
  expect(app.bots.list.mock.calls.length).toBe(reads + 2);
  await act(async () => {
    vi.advanceTimersByTime(30_000);
  });
  await settled();
  expect(app.bots.list.mock.calls.length).toBe(reads + 3);
});

test("an unavailable Bot's row opens the Bots page at that Bot and asks for no chat", async () => {
  const gone = { ...researcher, chat: { profile_revision: 1, started: true, archived: true } };
  const app = setup({ bots: [planner, gone] });
  await settled();
  await openBot("Researcher");
  expect(botsPage()).toBeTruthy();
  expect(sessionStorage.getItem("viki.bot")).toBe(SECOND);
  expect(app.bots.chat).not.toHaveBeenCalled();
});

test("a vault change while the chat request is pending makes the late answer open nothing", async () => {
  const app = setup();
  const request = deferredChat(app);
  await settled();
  await openBot("Planner");
  const signal = app.bots.chat.mock.calls[0]?.[1];
  expect(signal?.aborted).toBe(false);
  const original = app.shell.data.capabilities;
  const active = original.workspace.active;
  if (!active) throw new Error("The fixture has no active workspace");
  app.shell.data.capabilities = {
    ...original,
    workspace: { ...original.workspace, active: { ...active, id: SECOND, name: "Other" } },
  };
  await act(async () => mountedShellStore(app.container).refreshCapabilities());
  await settled();
  expect(signal?.aborted).toBe(true);
  await act(async () => request.resolve());
  await settled();
  expect(opened(app.socket, SESSION)).toBe(false);
  expect(sessionStorage.getItem("viki.selected")).toBeNull();
  expect(botsPage()).toBeNull();
});

test("unmounting aborts the pending chat request", async () => {
  const app = setup();
  deferredChat(app);
  await settled();
  await openBot("Planner");
  const signal = app.bots.chat.mock.calls[0]?.[1];
  expect(signal?.aborted).toBe(false);
  app.unmount();
  expect(signal?.aborted).toBe(true);
});

test("a settled chat request that opened the chat leaves the next Bot click free to ask", async () => {
  const app = setup();
  app.bots.chat.mockImplementation(async (row: BotRow) =>
    row.bot_id === SECOND
      ? {
          bot_id: SECOND,
          state_revision: 1,
          preview: { ...prepared, session_id: SECOND, profile_id: SECOND_PROFILE },
        }
      : { bot_id: BOT, state_revision: 1, preview: prepared },
  );
  await settled();
  await openBot("Planner");
  expect(opened(app.socket, SESSION)).toBe(true);
  await openBot("Researcher");
  expect(app.bots.chat).toHaveBeenCalledTimes(2);
  expect(opened(app.socket, SECOND)).toBe(true);
});

test("a settled chat request that was rejected leaves the next Bot click free to ask", async () => {
  const app = setup();
  app.bots.chat.mockRejectedValueOnce(new Error("unavailable"));
  await settled();
  await openBot("Planner");
  expect(botsPage()).toBeTruthy();
  await openBot("Planner");
  expect(app.bots.chat).toHaveBeenCalledTimes(2);
  expect(opened(app.socket, SESSION)).toBe(true);
});

/** Opens the Bot's listed chat so this window holds it, then sends it `turns` user messages. */
async function holdChat(app: ReturnType<typeof setup>, title: RegExp, id: string, turns = 1) {
  await clickIn(section(), title);
  const generation = prepared.generation ?? GENERATION;
  app.socket.synchronize(id, generation);
  for (let seq = 1; seq <= turns; seq++)
    await act(async () =>
      app.socket.receive({
        v: 2,
        type: "user.message",
        session_id: id,
        generation,
        request_id: "",
        seq,
        data: { text: "Hello", command: "", at: STAMP },
      }),
    );
  await settled();
}
/** The next rows poll no longer names any chat, so only what the window holds is left. */
async function dropRows(app: ReturnType<typeof setup>) {
  app.held.rows = [];
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  await settled();
}
const chatRows = () => [
  ...screen
    .getByRole("region", { name: "Bots and their chats" })
    .querySelectorAll(".rail-bot-chat"),
];
const fakeTimers = () =>
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
function threadsListing(app: ReturnType<typeof setup>, ids: string[]) {
  app.bots.threads.mockResolvedValue({
    bot_id: BOT,
    threads: ids.map((session_id) => ({ session_id })) as never,
    has_more: false,
  });
}

test("a held routine run with turns and no row is not listed under a Bot", async () => {
  fakeTimers();
  const routinesApi = {
    list: vi.fn().mockResolvedValue({
      routines: [
        {
          routine_id: "r-run",
          name: "Nightly",
          state: "enabled",
          current_revision: 1,
          state_revision: 1,
          schedule: { kind: "daily", timezone: "Asia/Tokyo" },
          next_run: "2099-01-01T00:00:00Z",
          last_run: null,
          last_attempt: null,
          active_run: { attempt_id: "a1", session_id: CHAT, state: "running", stop_by: null },
        },
      ],
      scheduler: SCHEDULER,
    }),
    run: vi.fn(),
  } as unknown as RoutinesApi;
  const app = setup({ rows: [botRow(CHAT, { title: "Plan the week" })], over: { routinesApi } });
  threadsListing(app, [CHAT]);
  await settled();
  await unfold("Planner");
  await holdChat(app, /Plan the week/, CHAT);
  await dropRows(app);
  expect(chatRows()).toHaveLength(1);
});

test("a held Bot-thread member with turns and no row is not listed under a Bot", async () => {
  fakeTimers();
  const app = setup({ rows: [botRow(CHAT, { title: "Plan the week" })] });
  threadsListing(app, [CHAT]);
  app.bots.groups.mockResolvedValue({
    threads: [
      {
        thread_id: "00000000-0000-4000-8000-000000000031",
        workspace_id: FAKE_WORKSPACE_ID,
        revision: 1,
        created_at: STAMP,
        updated_at: STAMP,
        state: {
          title: "Shared task",
          phase: "paused",
          members: [
            { key: BOT, bot_id: BOT, profile_id: PROFILE, session_id: CHAT, enabled: true },
          ],
          messages: [],
        },
      },
    ],
  });
  await settled();
  await unfold("Planner");
  await holdChat(app, /Plan the week/, CHAT);
  await dropRows(app);
  expect(chatRows()).toHaveLength(1);
});

test("a held Bot chat with no turn and no row is not listed as a pending chat", async () => {
  fakeTimers();
  const app = setup({ rows: [botRow(CHAT, { title: "Plan the week" })] });
  threadsListing(app, [CHAT]);
  await settled();
  await unfold("Planner");
  await holdChat(app, /Plan the week/, CHAT, 0);
  await dropRows(app);
  expect(chatRows()).toHaveLength(1);
});

test("a held, sent-to chat is listed under the Bot its profile names, in front or not", async () => {
  fakeTimers();
  const second = "00000000-0000-4000-8000-000000000015";
  const app = setup({
    rows: [botRow(CHAT, { title: "Plan the week" }), botRow(second, { title: "Plan the month" })],
  });
  threadsListing(app, [CHAT, second]);
  await settled();
  await unfold("Planner");
  await holdChat(app, /Plan the week/, CHAT);
  // The chat in front is now the other one: the first is named by its profile alone.
  await holdChat(app, /Plan the month/, second);
  await dropRows(app);
  expect(chatRows()).toHaveLength(3);
});

test("in a workspace that is not a vault the section says so and the rail reads no list", async () => {
  const app = setup({ persistent: false });
  await settled();
  expect(section().getByText("Open a vault to start your team.")).toBeTruthy();
  expect(section().queryByText("No Bots yet.")).toBeNull();
  expect(section().queryByRole("button", { name: "Add your team" })).toBeNull();
  expect(app.bots.list).not.toHaveBeenCalled();
  await menu("Manage Bots");
  expect(botsPage()).toBeTruthy();
});

test("leaving a vault and coming back lists the Bots at once while the list is read again", async () => {
  const app = setup();
  await settled();
  expect(section().getByRole("button", { name: "Open Planner" })).toBeTruthy();
  const listing = app.shell.data.workspaces;
  const persistent = (value: boolean) => ({
    ...listing,
    workspaces: listing.workspaces.map((row) => ({ ...row, persistent: value })),
  });
  const store = mountedShellStore(app.container);
  const reads = app.bots.list.mock.calls.length;
  app.shell.data.workspaces = persistent(false);
  await act(async () => store.refreshWorkspaces());
  await settled();
  expect(section().getByText("Open a vault to start your team.")).toBeTruthy();
  expect(section().queryByRole("button", { name: "Open Planner" })).toBeNull();
  expect(app.bots.list.mock.calls.length).toBe(reads);
  // The read after the return is still pending: the rows come from the list the rail kept.
  app.bots.list.mockImplementationOnce(() => new Promise(() => {}));
  app.shell.data.workspaces = persistent(true);
  await act(async () => store.refreshWorkspaces());
  await settled();
  expect(section().getByRole("button", { name: "Open Planner" })).toBeTruthy();
  expect(app.bots.list.mock.calls.length).toBe(reads + 1);
});

const started = { profile_revision: 1, started: true, archived: false };
const mainRow = (title = "Main chat") => botRow(SESSION, { title, bot_role: "main", bot_id: BOT });
const mainChatRow = () => clickIn(section(), /^Main chat/);

test("the Main chat row of a Bot whose chat is not held asks for the chat once and opens it", async () => {
  const app = setup({ bots: [{ ...planner, chat: started }, researcher], rows: [mainRow()] });
  await settled();
  await unfold("Planner");
  await mainChatRow();
  expect(app.bots.chat).toHaveBeenCalledExactlyOnceWith(
    { ...planner, chat: started },
    expect.any(AbortSignal),
  );
  expect(opened(app.socket, SESSION)).toBe(true);
  expect(sessionStorage.getItem("viki.selected")).toBe(SESSION);
  expect(
    app.socket.sent.some(
      (message) => message.type === "turn.send" || message.type === "session.new",
    ),
  ).toBe(false);
});

test("the Main chat row of a held chat opens it with no chat request", async () => {
  const app = setup({ bots: [{ ...planner, chat: started }, researcher], rows: [mainRow()] });
  await settled();
  await openBot("Planner");
  expect(app.bots.chat).toHaveBeenCalledTimes(1);
  await menu("Manage Bots");
  expect(botsPage()).toBeTruthy();
  sessionStorage.removeItem("viki.selected");
  // The Bot stays unfolded: its chat is the selected one.
  await mainChatRow();
  expect(app.bots.chat).toHaveBeenCalledTimes(1);
  expect(botsPage()).toBeNull();
  expect(sessionStorage.getItem("viki.selected")).toBe(SESSION);
});

test("the Main chat row of a Bot that never started its chat asks for the chat too", async () => {
  const app = setup();
  await settled();
  await unfold("Planner");
  await mainChatRow();
  expect(app.bots.chat).toHaveBeenCalledExactlyOnceWith(planner, expect.any(AbortSignal));
  expect(opened(app.socket, SESSION)).toBe(true);
  expect(botsPage()).toBeNull();
});

test("a Bot made while the Bots page was not mounted shows in the rail once the page opens", async () => {
  const app = setup();
  await settled();
  // Made elsewhere (Bot settings, another window): no focus event and no owner row follow.
  app.held.bots = [planner, researcher, newcomer];
  expect(section().queryByRole("button", { name: "Open Newcomer" })).toBeNull();
  const before = app.bots.list.mock.calls.length;
  await menu("Manage Bots");
  expect(section().getByRole("button", { name: "Open Newcomer" })).toBeTruthy();
  // The page's own read, and one by the rail that heard the list differs from its own.
  expect(app.bots.list.mock.calls.length - before).toBe(2);
});

const CHIEF = "00000000-0000-4000-8000-000000000041";
const CHIEF_SESSION = "00000000-0000-4000-8000-000000000042";
const CHIEF_PROFILE = "6a0d02f9-f8dc-4034-941d-03cedde6c839";

test("a seat's prepared Open conversation makes the rail read the Bot it made", async () => {
  const chief: BotRow = {
    ...planner,
    bot_id: CHIEF,
    profile_id: CHIEF_PROFILE,
    chat_session_id: CHIEF_SESSION,
    profile: profileOf(named("Chief")),
  };
  const app = setup({ bots: [] });
  app.profiles.create = vi.fn().mockResolvedValue(undefined);
  app.bots.create.mockImplementation(async () => {
    app.held.bots = [chief];
    return { bot: chief, replayed: false };
  });
  app.bots.chat.mockResolvedValue({
    bot_id: CHIEF,
    state_revision: 1,
    preview: { ...prepared, session_id: CHIEF_SESSION, profile_id: CHIEF_PROFILE },
  });
  await settled();
  await menu("Manage Bots");
  await clickIn(within(window.document.body), "Chief");
  expect(section().queryByRole("button", { name: "Open Chief" })).toBeNull();
  await clickIn(within(window.document.body), "Open conversation");
  expect(app.bots.create).toHaveBeenCalledTimes(1);
  expect(opened(app.socket, CHIEF_SESSION)).toBe(true);
  // The page's call carries no list, so the rail reads again and lists the new Bot: the page
  // leaves without a list read of its own that the rail could compare.
  expect(section().getByRole("button", { name: "Open Chief" })).toBeTruthy();
});

test("a Bot renamed in Bot settings shows under its new name on the way back to Chat", async () => {
  const app = setup();
  await settled();
  await menu("Manage Bots");
  await clickIn(within(window.document.body), "Bot settings");
  // The Bots page is not mounted here, so its list never hears of the rename.
  app.held.bots = [{ ...planner, profile: profileOf(named("Planner Prime")) }, researcher];
  expect(section().queryByRole("button", { name: "Open Planner Prime" })).toBeNull();
  await clickIn(sidebar(), "Chat");
  expect(section().getByRole("button", { name: "Open Planner Prime" })).toBeTruthy();
});

test("leaving Kanban for Chat adds no rail read: only the Bots view has a leave to count", async () => {
  const app = setup();
  await settled();
  const nav = () => within(screen.getByRole("navigation", { name: "Destinations" }));
  await clickIn(nav(), "Kanban");
  const before = app.bots.list.mock.calls.length;
  await clickIn(nav(), "Chat");
  expect(app.bots.list.mock.calls.length - before).toBe(0);
});

/** Pending reads throughout: the Vault view only has to be on screen. */
function fakeVaultApi(): VaultApi {
  const pending = () => new Promise<never>(() => {});
  return {
    entries: pending,
    note: pending,
    backlinks: pending,
    history: pending,
    bookmarks: async () => ({ bookmarks: [] }),
    addBookmark: pending,
    removeBookmark: pending,
    createNote: pending,
    saveNote: pending,
    recovery: async () => [],
  };
}

test("from the drawer over the Vault view, the Bots section's controls still leave the Vault", async () => {
  // Below 800 px the rail is a modal drawer, and the Vault refuses to be left under an open modal
  // unless the navigation names that modal as its origin.
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: 700 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  try {
    const app = setup({
      rows: [botRow(SESSION, { bot_role: "main" }), botRow(CHAT, { title: "Plan the week" })],
      over: { vaultApi: fakeVaultApi() },
    });
    await settled();
    const drawer = () => screen.queryByRole("dialog", { name: "Sessions and agents" });
    const vault = () => screen.queryByRole("heading", { level: 1, name: "Vault" });
    const openDrawer = async () => {
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Sessions and agents" }));
      });
      await settled();
      expect(drawer()).toBeTruthy();
    };
    const toVault = async () => {
      await openDrawer();
      await clickIn(sidebar(), "Vault");
      expect(vault()).toBeTruthy();
      expect(drawer()).toBeNull();
    };

    await toVault();
    await openDrawer();
    await menu("Manage Bots");
    expect(botsPage()).toBeTruthy();
    expect(vault()).toBeNull();
    expect(drawer()).toBeNull();

    await toVault();
    await openDrawer();
    await unfold("Planner");
    await clickIn(section(), /^Plan the week/);
    expect(vault()).toBeNull();
    expect(drawer()).toBeNull();
    expect(opened(app.socket, CHAT)).toBe(true);

    // The Bot's own row: its chat is asked for first, and the answer still names the drawer.
    await toVault();
    await openDrawer();
    await openBot("Planner");
    expect(app.bots.chat).toHaveBeenCalledTimes(1);
    expect(vault()).toBeNull();
    expect(drawer()).toBeNull();
    expect(opened(app.socket, SESSION)).toBe(true);
  } finally {
    vi.unstubAllGlobals();
  }
});
