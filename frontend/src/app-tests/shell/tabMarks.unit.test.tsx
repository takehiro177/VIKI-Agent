/**
 * Tab marks as App draws them: a Bot's face before a chat tab's title when the chat belongs to a
 * Bot of the active vault, and the chat's state mark after it. The harness (constants, fixtures,
 * `setup`, `settled`) is copied from `messaging/botsLeft.unit.test.tsx`; the terminal fakes from
 * `code/terminalPanes.unit.test.tsx`.
 */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import { blankProfileDocument, type ProfileApi } from "../../clients/profiles/profileApi";
import type {
  PreparedProfilePreview,
  ProfileLaunchApi,
} from "../../clients/profiles/profileLaunchApi";
import { serializeLayout } from "../../state/paneFormat";
import { openTab, openTerminal, singlePane } from "../../state/panes";
import type { TerminalRow } from "../../state/terminalProtocol";
import type { TerminalStreams } from "../../state/terminalStreams";
import type { Terminals, TerminalsSnapshot } from "../../state/terminals";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import { fakeDurable } from "../../testDurable";
import { readCss, ruleIn } from "../../testing/css";
import {
  capabilitiesFixture,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";

vi.mock("../../components/Terminals/TerminalScreens", () => ({
  TerminalScreens: class {
    mount(): void {}
    unmount(): void {}
    focus(): void {}
    dispose(): void {}
    fit(): void {}
    retain(): void {}
    setFontSize(): void {}
    applyTheme(): void {}
  },
}));
vi.mock("../../state/terminalNotices", () => ({
  useTerminalNotices: () => ({ unread: new Set<string>(), seen: () => {} }),
}));

beforeEach(() => {
  sessionStorage.clear();
  // Wide enough to dock both rails, as the terminal tab tests do.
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
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const BOT = "00000000-0000-4000-8000-000000000001";
const PROFILE = "00000000-0000-4000-8000-000000000002";
const SESSION = "00000000-0000-4000-8000-000000000003";
const SECOND = "00000000-0000-4000-8000-000000000004";
const SECOND_PROFILE = "00000000-0000-4000-8000-000000000008";
const CHAT = "00000000-0000-4000-8000-000000000011";
const RUN = "00000000-0000-4000-8000-000000000012";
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

interface Options {
  bots?: BotRow[];
  rows?: ReturnType<typeof sessionRow>[];
  over?: Partial<AppProps>;
}
function setup({ bots = [planner, researcher], rows = [], over = {} }: Options = {}) {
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
  const workspace = workspaceFixture({ policy: "ordinary" });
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
    // Tabs are drawn only with the session organization client, as in the terminal tab tests.
    organization: {
      list: async () => [],
      patch: async () => {
        throw new Error("unused");
      },
      remove: async () => true,
    },
    ...over,
  };
  const view = render(<App {...props} />);
  act(() => socket.open());
  return { bots: botsApi, held, socket, ...view };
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
const plainRow = () => sessionRow({ session_id: PLAIN, title: "Plain talk", modified: recently() });

/** The chat tabs the window starts with, `active` selected. */
function seedTabs(ids: string[], active: string): void {
  let layout = singlePane();
  for (const id of ids) layout = openTab(layout, id);
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(layout, active)));
}
const tab = (id: string) => window.document.getElementById(`session-tab-${id}`);
/** The name of the Bot whose face leads tab `id`, or null when none does. */
const faceOf = (id: string) =>
  tab(id)?.querySelector(".session-tab-lead .bot-face [aria-label]")?.getAttribute("aria-label") ??
  null;
const markOf = (id: string) =>
  tab(id)?.querySelector(".session-tab-label + .session-tab-mark .state-mark") ?? null;
function receive(app: ReturnType<typeof setup>, id: string, message: Record<string, unknown>) {
  return act(async () =>
    app.socket.receive({
      v: 2,
      session_id: id,
      generation: prepared.generation ?? GENERATION,
      request_id: "",
      ...message,
    }),
  );
}
const userMessage = (seq: number) => ({
  type: "user.message",
  seq,
  data: { text: "Hello", command: "", at: STAMP },
});

test("a Bot's main chat tab leads with the Bot's face, and its title text stays the title", async () => {
  seedTabs([PLAIN, SESSION], SESSION);
  const app = setup({
    rows: [plainRow(), botRow(SESSION, { title: "Daily plan", bot_role: "main" })],
  });
  await settled();
  expect(faceOf(SESSION)).toBe("Planner");
  const strip = tab(SESSION);
  expect(strip?.firstElementChild?.className).toBe("session-tab-lead");
  expect(window.document.querySelector(".conversation-title")?.textContent).toBe("Daily plan");
  expect(app.bots.chat).not.toHaveBeenCalled();
});

test("a Bot's task thread shows the Bot's face, a routine run and a plain chat show none", async () => {
  seedTabs([PLAIN, SESSION, CHAT, RUN], SESSION);
  setup({
    rows: [
      plainRow(),
      botRow(SESSION, { bot_role: "main" }),
      botRow(CHAT),
      botRow(RUN, { bot_role: "run" }),
    ],
  });
  await settled();
  expect(faceOf(CHAT)).toBe("Planner");
  expect(faceOf(RUN)).toBeNull();
  expect(faceOf(PLAIN)).toBeNull();
});

test("a held Bot chat that no session row names yet shows the Bot's face", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  seedTabs([PLAIN, CHAT], CHAT);
  const app = setup({ rows: [plainRow(), botRow(CHAT, { title: "Plan the week" })] });
  app.bots.threads.mockResolvedValue({
    bot_id: BOT,
    threads: [{ session_id: CHAT }] as never,
    has_more: false,
  });
  await settled();
  app.socket.synchronize(CHAT, prepared.generation ?? GENERATION);
  await receive(app, CHAT, userMessage(1));
  await settled();
  // The next rows poll no longer names the chat: only the held view does.
  app.held.rows = [plainRow()];
  await act(async () => {
    vi.advanceTimersByTime(60_000);
  });
  await settled();
  expect(tab(CHAT)).toBeTruthy();
  expect(faceOf(CHAT)).toBe("Planner");
});

test("a running chat shows the working mark after its title, a waiting one the needs mark, a settled one none", async () => {
  seedTabs([PLAIN, SESSION], SESSION);
  const app = setup({
    rows: [plainRow(), botRow(SESSION, { bot_role: "main", title: "Daily plan" })],
  });
  await settled();
  app.socket.synchronize(SESSION, prepared.generation ?? GENERATION);
  await settled();
  expect(markOf(SESSION)).toBeNull();
  await receive(app, SESSION, userMessage(1));
  await settled();
  expect(markOf(SESSION)?.getAttribute("data-state")).toBe("working");
  expect(markOf(SESSION)?.textContent).toBe("Working");
  await receive(app, SESSION, {
    type: "question.asked",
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
  });
  await settled();
  expect(markOf(SESSION)?.getAttribute("data-state")).toBe("needs");
  expect(window.document.querySelector(".conversation-title")?.textContent).toBe("Daily plan");
});

test("a settled chat on screen shows no mark", async () => {
  seedTabs([PLAIN, SESSION], SESSION);
  const app = setup({ rows: [plainRow(), botRow(SESSION, { bot_role: "main" })] });
  await settled();
  app.socket.synchronize(SESSION, prepared.generation ?? GENERATION);
  await receive(app, SESSION, userMessage(1));
  await receive(app, SESSION, {
    type: "turn.done",
    seq: 2,
    data: {
      status: "success",
      usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 },
      context_percent: null,
      duration_ms: 1,
    },
  });
  await settled();
  expect(tab(SESSION)).toBeTruthy();
  expect(markOf(SESSION)).toBeNull();
});

test("a tab that leads with a Bot's face asks for more width and stops shrinking sooner", () => {
  // Beside a chat tab's three buttons, the 18px face and a state mark leave the title four letters
  // at the plain 190px basis and one at the 150px floor. The strip scrolls instead.
  const css = readCss(import.meta.url, "../../components/Sessions/Sessions.css");
  const rule = ruleIn(css, ".session-tab:has(.session-tab-lead .bot-face)");
  expect(rule).toMatch(/flex-basis:\s*230px/);
  expect(rule).toMatch(/max-width:\s*260px/);
  expect(rule).toMatch(/min-width:\s*min\(190px, 100%\)/);
});

const TERMINAL = "11111111-1111-4111-8111-111111111111";
const CODE_ID = "55555555-5555-4555-8555-555555555555";
function terminalRow(): TerminalRow {
  return {
    terminal_id: TERMINAL,
    workspace_id: CODE_ID,
    worktree_id: null,
    agent: "shell",
    label: "Shell",
    title: "Build",
    activity: "working",
    failed: false,
    exit_code: null,
    ended: false,
    created_at: "2026-01-01T00:00:00Z",
    cols: 80,
    rows: 24,
  };
}

test("a terminal tab still leads with the terminal icon", async () => {
  let snapshot: TerminalsSnapshot = { ready: false, supported: true, windowsBuild: null, rows: [] };
  const listeners = new Set<() => void>();
  const terminals: Terminals = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    agents: async () => null,
    start: async () => ({ code: "unavailable" }),
    close: () => true,
  };
  const streams: TerminalStreams = { attach: () => () => {}, input: () => {}, resize: () => {} };
  const layout = openTerminal(openTab(singlePane(), PLAIN), TERMINAL);
  if (!layout) throw new Error("no room for the terminal tab");
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(layout, PLAIN)));
  setup({ rows: [plainRow()], over: { terminals, terminalStreams: streams } });
  await settled();
  act(() => {
    snapshot = { ...snapshot, ready: true, rows: [terminalRow()] };
    for (const listener of [...listeners]) listener();
  });
  await settled();
  const terminal = window.document.getElementById("session-tab-t1");
  expect(terminal?.firstElementChild?.className).toBe("session-tab-lead");
  expect(terminal?.querySelector(".terminal-tab-lead svg")).toBeTruthy();
  expect(terminal?.querySelector(".bot-face")).toBeNull();
});
