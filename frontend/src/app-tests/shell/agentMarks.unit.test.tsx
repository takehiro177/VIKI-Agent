/**
 * Agent and chat marks as App wires them: a terminal tab, its Live now row and its search hit lead
 * with the agent's icon; a chat's tab, Live now row and Home name what it runs on. The harness is
 * copied from `shell/tabMarks.unit.test.tsx`, trimmed to what these checks need.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import {
  type ModelConnectionsApi,
  ModelConnectionsContext,
  type ModelConnectionsListing,
} from "../../clients/app/modelConnectionsApi";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import { blankProfileDocument, type ProfileApi } from "../../clients/profiles/profileApi";
import type { ProfileLaunchApi } from "../../clients/profiles/profileLaunchApi";
import { t } from "../../i18n/t";
import { serializeLayout } from "../../state/paneFormat";
import { openTab, openTerminal, singlePane } from "../../state/panes";
import type { TerminalRow } from "../../state/terminalProtocol";
import type { TerminalStreams } from "../../state/terminalStreams";
import type { Terminals, TerminalsSnapshot } from "../../state/terminals";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import { fakeDurable } from "../../testDurable";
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
    claim(): void {}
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
  listConnections.mockReset();
  listConnections.mockImplementation(connectionListing);
  sessionStorage.clear();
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
  vi.unstubAllGlobals();
});

const BOT = "00000000-0000-4000-8000-000000000001";
const PROFILE = "00000000-0000-4000-8000-000000000002";
const SESSION = "00000000-0000-4000-8000-000000000003";
const PLAIN = "00000000-0000-4000-8000-000000000014";
const CUSTOM = "00000000-0000-4000-8000-000000000015";
const STAMP = "2026-10-14T00:00:00.000Z";
const SCHEDULER = { state: "running", attended: true, paused: false } as const;
const CONNECTION_REF = "viki-llm/11111111-1111-4111-8111-111111111111/example/model";

const document_ = blankProfileDocument();
document_.identity.name = "Planner";
document_.identity.purpose = "Review tasks";
const planner: BotRow = {
  bot_id: BOT,
  profile_id: PROFILE,
  workspace_id: FAKE_WORKSPACE_ID,
  chat_session_id: SESSION,
  state_revision: 1,
  created_at: STAMP,
  updated_at: STAMP,
  profile: { revision: 1, archived: false, identity: document_.identity },
  workspace: { name: "My notes", policy: "ordinary", active: true },
  chat: { profile_revision: 1, started: false, archived: false },
  routine_ids: [],
  delivery: { enabled: false, available: false, reason: "not_connected" },
  latest_delivery: null,
};

async function settled() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}
const recently = () => new Date(Date.now() - 60_000).toISOString();

const listConnections = vi.fn<ModelConnectionsApi["list"]>();
const connectionsApi: ModelConnectionsApi = {
  list: (signal) => listConnections(signal),
  save: vi.fn(),
  remove: vi.fn(),
  test: vi.fn(),
  discover: vi.fn(),
  updateKey: vi.fn(),
};
const connectionListing = async (): Promise<ModelConnectionsListing> => ({
  revision: 1,
  default_model: null,
  connections: [
    {
      id: "11111111-1111-4111-8111-111111111111",
      model_ref: CONNECTION_REF,
      name: "Mylab",
      model: "example/model",
      base_url: "https://models.example/v1",
      api_mode: "responses",
      has_api_key: true,
      is_default: false,
    },
  ],
});

function setup(
  over: Partial<AppProps> = {},
  rows = [sessionRow({ session_id: PLAIN, title: "Plain talk", modified: recently() })],
) {
  const botsApi = {
    groups: vi.fn().mockResolvedValue({ threads: [] }),
    removeGroup: vi.fn(),
    threads: vi.fn().mockResolvedValue({ bot_id: BOT, threads: [], has_more: false }),
    list: vi.fn(async () => ({ bots: [planner], scheduler: SCHEDULER })),
    get: vi.fn(),
    create: vi.fn(),
    chat: vi.fn(),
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
    // A Bot chat's review reads it; it never needs to answer here.
    inspect: vi.fn(() => new Promise<never>(() => {})),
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
  rest.sessions = async () => ({ sessions: rows, state: "ready", reason: "", omitted: 0 });
  const { viki, socket } = fakeViki();
  const props: AppProps = {
    viki,
    rest,
    durable: fakeDurable(),
    shell,
    botsApi,
    profileApi: profiles,
    profileLaunchApi: launch,
    organization: {
      list: async () => [],
      patch: async () => {
        throw new Error("unused");
      },
      remove: async () => true,
    },
    ...over,
  };
  const view = render(
    <ModelConnectionsContext.Provider value={connectionsApi}>
      <App {...props} />
    </ModelConnectionsContext.Provider>,
  );
  act(() => socket.open());
  return { socket, ...view };
}

const tab = (id: string) => window.document.getElementById(`session-tab-${id}`);
const lead = (id: string) => tab(id)?.querySelector(".session-tab-lead") ?? null;

function receive(app: ReturnType<typeof setup>, id: string, message: Record<string, unknown>) {
  return act(async () =>
    app.socket.receive({
      v: 2,
      session_id: id,
      generation: GENERATION,
      request_id: "",
      ...message,
    }),
  );
}
const started = (model: string) => ({
  type: "session.started",
  seq: 1,
  data: {
    model,
    mode: "auto",
    effort: "low",
    commands: [],
    agents: [],
    models: [{ value: "sonnet", label: "Sonnet", description: "" }],
    cli_version: "2.1.259",
    resumed: true,
  },
});
/** The vault's report that chat `id` is live, which is what puts a chat in Live now. */
const liveReport = (id: string) => ({
  type: "vault.sessions",
  session_id: "",
  seq: 1,
  data: { others: [], live: [id] },
});
const userMessage = {
  type: "user.message",
  seq: 2,
  data: { text: "Hello", command: "", at: STAMP },
};

const X = "11111111-1111-4111-8111-111111111111";
const Y = "22222222-2222-4222-8222-222222222222";
const CODE_ID = "55555555-5555-4555-8555-555555555555";
function terminalRow(id: string, agent: string, label: string, title: string): TerminalRow {
  return {
    terminal_id: id,
    workspace_id: CODE_ID,
    worktree_id: null,
    agent,
    label,
    title,
    activity: "working",
    failed: false,
    exit_code: null,
    ended: false,
    created_at: "2026-01-01T00:00:00Z",
    cols: 80,
    rows: 24,
  };
}

async function withTerminals() {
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
  const streams: TerminalStreams = {
    attach: () => () => {},
    input: () => {},
    resize: () => {},
    claim: () => {},
  };
  let layout = openTerminal(openTab(singlePane(), PLAIN), X);
  if (layout) layout = openTerminal(layout, Y);
  if (!layout) throw new Error("no room for the terminal tabs");
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(layout, PLAIN)));
  const app = setup({ terminals, terminalStreams: streams });
  await settled();
  act(() => {
    snapshot = {
      ...snapshot,
      ready: true,
      rows: [
        terminalRow(X, "codex", "Codex", "Fix build"),
        terminalRow(Y, "shell", "Shell", "Scratch"),
      ],
    };
    for (const listener of [...listeners]) listener();
  });
  await settled();
  return app;
}

test("a terminal tab leads with its agent's icon, a shell tab with the terminal glyph", async () => {
  await withTerminals();
  const agentLead = lead("t1");
  expect(
    agentLead?.querySelector('.terminal-tab-lead img[src="/logos/agents/codex.svg"]'),
  ).toBeTruthy();
  expect(agentLead?.querySelector("svg")).toBeNull();
  const shellLead = lead("t2");
  expect(shellLead?.querySelector(".terminal-tab-lead svg")).toBeTruthy();
  expect(shellLead?.querySelector("img")).toBeNull();
});

test("a Live now terminal row shows its agent's icon and keeps its kind word", async () => {
  await withTerminals();
  const row = window.document.querySelector(`[data-live-key="terminal:${X}"]`);
  const kind = row?.querySelector(".live-now-kind");
  expect(kind?.querySelector('img[src="/logos/agents/codex.svg"]')).toBeTruthy();
  expect(kind?.querySelector(".sr-only")?.textContent).toBeTruthy();
});

test("a search hit for a terminal shows its agent's icon before the program chip", async () => {
  await withTerminals();
  await act(async () => {
    fireEvent.keyDown(window.document.body, { key: "k", code: "KeyK", ctrlKey: true });
  });
  await settled();
  const input = screen.getByPlaceholderText("Search sessions");
  await act(async () => {
    fireEvent.change(input, { target: { value: "fix" } });
  });
  const hits = screen.getByRole("list", { name: t("terminals.title") });
  const hit = within(hits).getByText("Fix build").closest(".hit-heading");
  expect(hit?.querySelector('img[src="/logos/agents/codex.svg"]')).toBeTruthy();
  expect(hit?.querySelector(".chip")?.textContent).toBe("Codex");
});

test("an ordinary chat's tab leads with Claude Code and names what it runs on", async () => {
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(singlePane(), PLAIN)));
  const app = setup();
  await settled();
  expect(tab(PLAIN)?.getAttribute("title")).toBeNull();
  app.socket.synchronize(PLAIN, GENERATION);
  await receive(app, PLAIN, started("sonnet"));
  await settled();
  expect(lead(PLAIN)?.querySelector('img[src="/logos/agents/claude.svg"]')).toBeTruthy();
  expect(tab(PLAIN)?.getAttribute("title")).toBe("VIKI · Powered by Claude · Sonnet · low");
});

/** Chat `id` working and reported live while the other tab `away` is the one on screen: the
 * on-screen chat is pinned out of Live now until it has been live, so the row shows for the other. */
async function workingInBackground(
  app: ReturnType<typeof setup>,
  id: string,
  model: string,
  away: string,
) {
  await settled();
  app.socket.synchronize(id, GENERATION);
  await receive(app, id, started(model));
  await receive(app, id, userMessage);
  await receive(app, id, liveReport(id));
  await act(async () => {
    fireEvent.click(tab(away) as Element);
  });
  await settled();
}
const liveKind = (id: string) =>
  window.document.querySelector(`[data-live-key="session:${id}"] .live-now-kind`);

test("a chat on a saved connection leads with a tile and names the connection and its model", async () => {
  const rows = [
    sessionRow({ session_id: CUSTOM, title: "Custom talk", modified: recently() }),
    sessionRow({ session_id: PLAIN, title: "Plain talk", modified: recently() }),
  ];
  let layout = openTab(singlePane(), PLAIN);
  layout = openTab(layout, CUSTOM);
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(layout));
  const app = setup({}, rows);
  await workingInBackground(app, CUSTOM, CONNECTION_REF, PLAIN);
  expect(lead(CUSTOM)?.querySelector(".mark-tile")?.textContent).toBe("M");
  expect(tab(CUSTOM)?.getAttribute("title")).toBe("VIKI · Mylab · example/model");
  expect(liveKind(CUSTOM)?.querySelector(".mark-tile")?.textContent).toBe("M");
});

test("a Bot chat's tab keeps its face and names the Bot with what it runs on", async () => {
  const rows = [
    sessionRow({
      session_id: SESSION,
      title: "Daily plan",
      modified: recently(),
      bot: true,
      bot_id: BOT,
      bot_role: "main",
    }),
  ];
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(singlePane(), SESSION)));
  const app = setup({}, rows);
  await settled();
  app.socket.synchronize(SESSION, GENERATION);
  await receive(app, SESSION, started("sonnet"));
  await settled();
  expect(lead(SESSION)?.querySelector(".bot-face")).toBeTruthy();
  expect(lead(SESSION)?.querySelector(".viki-mark")).toBeNull();
  expect(tab(SESSION)?.getAttribute("title")).toBe("Planner · Powered by Claude · Sonnet · low");
});

test("a chat's Live now row leads with Claude Code", async () => {
  const rows = [
    sessionRow({ session_id: CUSTOM, title: "Other talk", modified: recently() }),
    sessionRow({ session_id: PLAIN, title: "Plain talk", modified: recently() }),
  ];
  let layout = openTab(singlePane(), PLAIN);
  layout = openTab(layout, CUSTOM);
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(layout));
  const app = setup({}, rows);
  await workingInBackground(app, CUSTOM, "sonnet", PLAIN);
  expect(liveKind(CUSTOM)?.querySelector('img[src="/logos/agents/claude.svg"]')).toBeTruthy();
});

test("a chat's Home names the model it runs on", async () => {
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(singlePane(), PLAIN)));
  const app = setup();
  await settled();
  expect(window.document.querySelector(".chat-home-runs")).toBeNull();
  app.socket.synchronize(PLAIN, GENERATION);
  await receive(app, PLAIN, started("sonnet"));
  await settled();
  expect(window.document.querySelector(".chat-home-runs")?.textContent).toBe(
    "Powered by Claude · Sonnet · low",
  );
});

test("the saved connections are read only once a chat runs on one", async () => {
  const rows = [
    sessionRow({ session_id: CUSTOM, title: "Custom talk", modified: recently() }),
    sessionRow({ session_id: PLAIN, title: "Plain talk", modified: recently() }),
  ];
  let layout = openTab(singlePane(), CUSTOM);
  layout = openTab(layout, PLAIN);
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(layout));
  const app = setup({}, rows);
  await settled();
  app.socket.synchronize(PLAIN, GENERATION);
  await receive(app, PLAIN, started("sonnet"));
  await settled();
  expect(listConnections).not.toHaveBeenCalled();
  // The connection chat opens in the background, so only the App's own list can name it.
  await act(async () => {
    fireEvent.click(tab(CUSTOM) as Element);
  });
  app.socket.synchronize(CUSTOM, GENERATION);
  await receive(app, CUSTOM, started(CONNECTION_REF));
  await act(async () => {
    fireEvent.click(tab(PLAIN) as Element);
  });
  await settled();
  expect(listConnections).toHaveBeenCalled();
  expect(tab(CUSTOM)?.getAttribute("title")).toBe("VIKI · Mylab · example/model");
});
