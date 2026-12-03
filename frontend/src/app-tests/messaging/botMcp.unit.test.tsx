/** The Bot MCP switches and the chat dialog's setup panel as the real App wires them: Bot settings
 * reads and writes `bots.mcp_off` through the shell store, and the composer's MCP dialog learns
 * the folder new chats start in. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki } from "../../accept/m3b/fakes";
import type { SettingsView } from "../../clients/app/shellApi";
import {
  type InventoryApi,
  InventoryApiError,
  type McpServerRow,
  type ToolInventory,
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
import { BOT_MCP_OFF_KEY, parseBotMcpOff } from "../../components/Bots/botMcpOff";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  FAKE_VAULT_ROOT,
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

/** The settings document as a server that knows `bots.mcp_off` sends it. */
function withMcpOffKey(view: SettingsView): SettingsView {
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
    effective: { ...view.effective, [BOT_MCP_OFF_KEY]: "{}" },
  };
}

function mount(settings: SettingsView, running = true) {
  const bots = {
    groups: vi.fn(),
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
    inspect: vi
      .fn()
      .mockImplementation((id) =>
        id === SESSION
          ? Promise.resolve(prepared)
          : Promise.reject(new ProfileLaunchApiError(404, "not_found")),
      ),
  };
  const inventory: InventoryApi = {
    // A Bot whose chat is not running has no servers to list: the section's empty state.
    get: running
      ? vi.fn().mockResolvedValue(INVENTORY)
      : vi.fn().mockRejectedValue(new InventoryApiError(409, "not_running")),
  };
  const mcp: McpServersApi = {
    setEnabled: vi.fn().mockResolvedValue(undefined),
    reconnect: vi.fn().mockResolvedValue(undefined),
  };
  const workspace = workspaceFixture();
  const shell = fakeShellApi({
    settings,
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
    rest: fakeRest(),
    durable: fakeDurable(),
    shell,
    botsApi: bots,
    profileApi: profiles,
    profileLaunchApi: launch,
    inventoryApi: inventory,
    mcpServersApi: mcp,
  };
  const view = render(<App {...props} />);
  act(() => socket.open());
  return { shell, inventory, bots, socket, ...view };
}

const sidebar = () => within(screen.getByRole("navigation", { name: "Navigation and sessions" }));
async function click(name: string) {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name }));
  });
}
async function openBotSettings() {
  await settled();
  // The Bots page opens from the Bots section's "+" menu in the left rail.
  const trigger = sidebar().getByRole("button", { name: "Add or manage Bots" });
  trigger.focus();
  await act(async () => {
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
  });
  await act(async () => fireEvent.click(screen.getByRole("menuitem", { name: "Manage Bots" })));
  await click("Planner");
  await click("Edit profile");
  await settled();
}
const known = (values: Record<string, unknown> = {}) =>
  withMcpOffKey(settingsFixture({ "onboarding.completed": true, ...values }));
const switchOf = (name: string) => screen.getByRole<HTMLInputElement>("switch", { name });
const GROUP = "Use servers from your Claude Code";

/** The patches that carried `bots.mcp_off`: the Bot's colour is written to the same document by
 * the hue assigner, and that write is not what these tests look at. */
function mcpPatches(shell: ReturnType<typeof fakeShellApi>) {
  return shell.calls
    .filter((call) => call.method === "patchSettings")
    .map((call) => call.args[2] as Record<string, unknown>)
    .filter((changes) => BOT_MCP_OFF_KEY in changes);
}

test("Bot settings draws the MCP servers section with both groups and the add field", async () => {
  mount(known());
  await openBotSettings();
  const section = within(
    screen.getByRole("heading", { name: "MCP servers" }).closest("section") as HTMLElement,
  );
  expect(section.getByRole("heading", { name: "From your Claude Code" })).toBeTruthy();
  expect(section.getByRole("heading", { name: "Only this Bot" })).toBeTruthy();
  expect(section.getByLabelText("Add a server")).toBeTruthy();
  expect(section.getByRole("switch", { name: "alpha" })).toBeTruthy();
  expect(section.getByRole("switch", { name: "beta" })).toBeTruthy();
  for (const gone of ["MCP configuration", "Transport", "Import MCP JSON"])
    expect(screen.queryByText(gone)).toBeNull();
});

test("switching one Claude Code server off sends one bots.mcp_off patch for that Bot and server", async () => {
  const { shell } = mount(known());
  await openBotSettings();
  expect(switchOf("alpha").checked).toBe(true);
  await act(async () => fireEvent.click(switchOf("alpha")));
  await settled();
  const patches = mcpPatches(shell);
  expect(patches).toHaveLength(1);
  expect(Object.keys(patches[0] as object)).toEqual([BOT_MCP_OFF_KEY]);
  expect(parseBotMcpOff((patches[0] as Record<string, unknown>)[BOT_MCP_OFF_KEY])).toEqual({
    [BOT]: { all: false, off: ["alpha"] },
  });
  expect(switchOf("alpha").checked).toBe(false);
  expect(within(switchOf("alpha").closest("li") as HTMLElement).getByText("Off")).toBeTruthy();
  expect(switchOf("beta").checked).toBe(true);
});

test("a read-only settings snapshot stops every MCP switch", async () => {
  mount({ ...known(), read_only: true, reason: "corrupt" });
  await openBotSettings();
  for (const name of [GROUP, "alpha", "beta"]) expect(switchOf(name).disabled).toBe(true);
});

test("a server that does not list bots.mcp_off stops every MCP switch", async () => {
  mount(settingsFixture({ "onboarding.completed": true }));
  await openBotSettings();
  for (const name of [GROUP, "alpha", "beta"]) expect(switchOf(name).disabled).toBe(true);
});

test("Open chat in Bot settings opens that Bot's own chat without starting a turn", async () => {
  const { bots, socket } = mount(known(), false);
  await openBotSettings();
  // The Bot changed since the section read its row (a code folder, say): the newer row is the
  // one the chat is asked with, or the server would refuse a stale revision.
  const newer = { ...bot, state_revision: 2 };
  bots.get.mockResolvedValue({ bot: newer, chat_status: { state: "prepared", blockers: [] } });
  bots.chat.mockResolvedValue({ bot_id: BOT, state_revision: 2, preview: prepared });
  await click("Open chat");
  await settled();
  expect(bots.chat).toHaveBeenCalledExactlyOnceWith(newer);
  expect(sessionStorage.getItem("viki.selected")).toBe(SESSION);
  expect(
    socket.sent.some(
      (message) => message.type === "session.open" && message.session_id === SESSION,
    ),
  ).toBe(true);
  expect(
    socket.sent.some((message) => message.type === "turn.send" || message.type === "session.new"),
  ).toBe(false);
  expect(screen.queryByRole("heading", { name: "MCP servers" })).toBeNull();
});

test("a Bot chat that cannot start takes Open chat to the Bot's desk, which says why", async () => {
  const { bots, socket } = mount(known(), false);
  await openBotSettings();
  bots.chat.mockRejectedValue(new Error("Bot chat unavailable"));
  await click("Open chat");
  await settled();
  expect(bots.chat).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Open conversation" })).toBeTruthy();
  expect(sessionStorage.getItem("viki.selected")).not.toBe(SESSION);
  expect(socket.sent.some((message) => message.type === "session.open")).toBe(false);
});

test("the chat's MCP dialog names the folder new chats start in", async () => {
  mount(known());
  await settled();
  await click("MCP servers");
  await click("Add an MCP server");
  const where = within(
    screen.getByRole("heading", { name: "Where to put .mcp.json" }).parentElement as HTMLElement,
  );
  expect(where.getByText(FAKE_VAULT_ROOT)).toBeTruthy();
});
