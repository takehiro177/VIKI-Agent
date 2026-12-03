/**
 * The right sidebar's Connectors tab for a Bot's chat as the real App wires it: the tab says what
 * Bot settings says (the Bot's own `bots.mcp_off` switches over the live inventory), a plain chat
 * keeps the live words, and "Change in Bot settings" opens that Bot's profile. The tab's own
 * suite is components/RightRail/ConnectorsTab.unit.test.tsx.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { SettingsView } from "../../clients/app/shellApi";
import type {
  InventoryApi,
  McpServerRow,
  ToolInventory,
} from "../../clients/conversations/inventoryApi";
import type { McpServersApi } from "../../clients/conversations/mcpServersApi";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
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
import { BOT_MCP_OFF_KEY, withBotMcpOff } from "../../components/Bots/botMcpOff";
import type { Envelope, SessionRow } from "../../protocol";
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
});

const BOT = "00000000-0000-4000-8000-000000000001";
const PROFILE = "00000000-0000-4000-8000-000000000002";
const SESSION = "00000000-0000-4000-8000-000000000003";
const THREAD = "00000000-0000-4000-8000-000000000006";
const STAMP = "2026-12-03T00:00:00.000Z";
const document = blankProfileDocument();
document.identity.name = "Planner";
document.identity.purpose = "Review tasks";
const bot: BotRow = {
  bot_id: BOT,
  profile_id: PROFILE,
  workspace_id: FAKE_WORKSPACE_ID,
  chat_session_id: SESSION,
  state_revision: 1,
  created_at: STAMP,
  updated_at: STAMP,
  profile: { revision: 1, archived: false, identity: document.identity },
  workspace: { name: "My notes", policy: "ordinary", active: true },
  chat: { profile_revision: 1, started: true, archived: false },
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

function server(name: string): McpServerRow {
  return {
    name,
    status: "connected",
    scope: null,
    source: null,
    server_name: null,
    server_version: null,
    egress: null,
    tools: null,
    tools_omitted: false,
  };
}
const INVENTORY: ToolInventory = {
  observed_at: null,
  mcp_servers: [server("alpha"), server("beta")],
  mcp_tools: [],
  skills: [],
  memory_files: [],
  system_tools: [],
  agents: [],
  reasons: {},
};

async function settled() {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

/** The settings document as a server that knows `bots.mcp_off` sends it, with alpha switched off
 * for the Bot. */
function withAlphaOff(view: SettingsView): SettingsView {
  const text = withBotMcpOff({}, BOT, { all: false, off: ["alpha"] });
  return {
    ...view,
    keys: {
      ...view.keys,
      [BOT_MCP_OFF_KEY]: {
        scope: "app",
        applies: "now",
        kind: "string",
        allowed: null,
        default: "{}",
        personal: true,
      },
    },
    effective: { ...view.effective, [BOT_MCP_OFF_KEY]: text },
  };
}

/** A chat's binding as the server reports it once the chat has a saved Bot identity: the server's
 * MCP gate exists for exactly these chats. */
const withIdentity = (preview: PreparedProfilePreview): PreparedProfilePreview => ({
  ...preview,
  bot_memory: { bot_id: BOT, ref: `bots/${BOT}`, routine: false },
});

/** `thread`: what the binding of the chat THREAD says. "saved" has a saved Bot identity, "listed"
 * is bound to the Bot's profile and vault only, and without it the chat has no binding. */
function mount(rows: SessionRow[] = [], thread?: "saved" | "listed") {
  const bots = {
    groups: vi.fn().mockResolvedValue({ threads: [] }),
    removeGroup: vi.fn(),
    threads: vi.fn().mockResolvedValue({ bot_id: BOT, threads: [], has_more: false }),
    list: vi.fn().mockResolvedValue({
      bots: [bot],
      scheduler: { state: "running", attended: true, paused: false },
    }),
    get: vi.fn().mockResolvedValue({ bot, chat_status: { state: "prepared", blockers: [] } }),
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
        identity: document.identity,
        runtime: document.runtime,
        provenance: document.provenance,
      } satisfies ProfileSummary,
    ]),
    get: vi.fn().mockResolvedValue({
      profile_id: PROFILE,
      revision: 1,
      current_revision: 1,
      state_revision: 1,
      created_at: STAMP,
      updated_at: STAMP,
      archived: false,
      document,
    }),
    create: vi.fn(),
    revise: vi.fn(),
    archive: vi.fn(),
    duplicate: vi.fn(),
    compare: vi.fn(),
  };
  const launch: ProfileLaunchApi = {
    // Never answers: the Bot settings page under test does not need the launch capabilities.
    capabilities: vi.fn(() => new Promise<never>(() => {})),
    models: vi.fn().mockResolvedValue({ models: [] }),
    prepare: vi.fn(),
    inspect: vi.fn().mockImplementation((id) => {
      if (id === SESSION) return Promise.resolve(withIdentity(prepared));
      if (id === THREAD && thread) {
        const binding = { ...prepared, session_id: THREAD, started: true };
        return Promise.resolve(thread === "saved" ? withIdentity(binding) : binding);
      }
      return Promise.reject(new ProfileLaunchApiError(404, "not_found"));
    }),
  };
  const inventory: InventoryApi = { get: vi.fn().mockResolvedValue(INVENTORY) };
  const mcp: McpServersApi = {
    setEnabled: vi.fn().mockResolvedValue(undefined),
    reconnect: vi.fn().mockResolvedValue(undefined),
  };
  const workspace = workspaceFixture();
  const shell = fakeShellApi({
    settings: withAlphaOff(settingsFixture({ "onboarding.completed": true })),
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
    rest: fakeRest({ sessions: rows }),
    durable: fakeDurable(),
    shell,
    botsApi: bots,
    profileApi: profiles,
    profileLaunchApi: launch,
    inventoryApi: inventory,
    mcpServersApi: mcp,
  };
  render(<App {...props} />);
  act(() => socket.open());
  return { socket };
}

const rail = () => within(screen.getByRole("region", { name: "Bots and their chats" }));
const tablist = () => screen.getByRole("tablist", { name: "Right sidebar" });

async function selectConnectors() {
  await act(async () => {
    fireEvent.click(within(tablist()).getByRole("tab", { name: "Connectors" }));
  });
  await settled();
}

async function openBotChat() {
  await settled();
  await act(async () => {
    fireEvent.click(rail().getByRole("button", { name: "Open Planner" }));
  });
  await settled();
}

/** A plain chat: "New session", then the handshake. */
async function openPlainChat(socket: {
  sent: Record<string, unknown>[];
  receive: (m: unknown) => void;
}) {
  await settled();
  fireEvent.click(screen.getByText("New session"));
  const opened = socket.sent.findLast((item) => item.type === "session.open") as {
    session_id: string;
  };
  act(() =>
    socket.receive({
      v: 2,
      generation: GENERATION,
      request_id: "",
      type: "session.started",
      session_id: opened.session_id,
      seq: 1,
      data: {
        model: "sonnet",
        mode: "auto",
        effort: "low",
        commands: [],
        agents: [],
        models: [],
        cli_version: "2.1.259",
        resumed: true,
      },
    } as Envelope),
  );
  await settled();
}

const rowOf = (name: string) =>
  within(screen.getByText(name, { selector: ".rail-mcp-name" }).closest("li") as HTMLElement);
const LINK = "Change in Bot settings";

test("a Bot's chat shows a server its switch turned off as Off", async () => {
  mount();
  await openBotChat();
  await selectConnectors();
  expect(rowOf("alpha").getByText("Off")).toBeTruthy();
  expect(rowOf("beta").getByText("Connected")).toBeTruthy();
});

test("the same inventory in a plain chat reads Connected and offers no Bot settings link", async () => {
  const { socket } = mount();
  await openPlainChat(socket);
  await selectConnectors();
  expect(rowOf("alpha").getByText("Connected")).toBeTruthy();
  expect(screen.queryByRole("button", { name: LINK })).toBeNull();
});

test("Change in Bot settings opens Bot settings on that Bot's profile", async () => {
  mount();
  await openBotChat();
  await selectConnectors();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: LINK }));
  });
  await settled();
  expect(screen.getByRole("switch", { name: "Use servers from your Claude Code" })).toBeTruthy();
  expect(screen.getByRole("switch", { name: "alpha" })).toBeTruthy();
});

const threadRow = () =>
  sessionRow({
    session_id: THREAD,
    title: "Plan the week",
    modified: new Date().toISOString(),
    bot: true,
    bot_id: BOT,
    bot_role: "chat",
  });

async function openThread() {
  await settled();
  await act(async () => {
    fireEvent.click(rail().getByRole("button", { name: "Planner chats" }));
  });
  await settled();
  await act(async () => {
    fireEvent.click(rail().getByRole("button", { name: /Plan the week/ }));
  });
  await settled();
}

test("a chat listed under a Bot without a saved Bot identity keeps the plain list", async () => {
  // The session list names the Bot for this chat by profile and vault alone. The server gates a
  // chat by its saved Bot identity, so the Bot's switch does not apply here and the tab must not
  // say it does.
  mount([threadRow()], "listed");
  await openThread();
  await selectConnectors();
  expect(rowOf("alpha").getByText("Connected")).toBeTruthy();
  expect(screen.queryByRole("button", { name: LINK })).toBeNull();
});

test("a Bot's chat follows the Bot's switches by its saved Bot identity alone", async () => {
  // The header's own Bot lookup finds nothing for this chat (the Bot's thread listing is empty),
  // as in the Code view or for a run: the saved identity is enough.
  mount([threadRow()], "saved");
  await openThread();
  await selectConnectors();
  expect(rowOf("alpha").getByText("Off")).toBeTruthy();
  expect(screen.getByRole("button", { name: LINK })).toBeTruthy();
});
