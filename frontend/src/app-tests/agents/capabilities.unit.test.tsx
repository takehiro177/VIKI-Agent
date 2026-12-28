import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import {
  FakeSocket,
  fakeRest,
  fakeViki,
  GENERATION,
  sessionRow,
  snapshotData,
} from "../../accept/m3b/fakes";
import type { InventoryApi } from "../../clients/conversations/inventoryApi";
import type { NativeAssetsApi } from "../../clients/profiles/nativeAssetsApi";
import {
  blankProfileDocument,
  type ProfileApi,
  type ProfileDefinition,
} from "../../clients/profiles/profileApi";
import { Shell } from "../../components/Shell/Shell";
import { createViki } from "../../state/viki";
import { fakeDurable } from "../../testDurable";
import {
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";

const PROFILE = "00000000-0000-4000-8000-000000000001";
const AT = "2026-10-12T00:00:00.000Z";

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

function profileApi(): ProfileApi {
  const document = blankProfileDocument();
  document.identity.name = "Synthetic profile";
  document.tools.mcp_configuration = {
    servers: [
      {
        name: "Library",
        transport: "stdio",
        command: "synthetic",
        args: [],
        url: null,
        note: null,
      },
    ],
  };
  const source: ProfileDefinition = {
    profile_id: PROFILE,
    revision: 1,
    current_revision: 1,
    state_revision: 1,
    created_at: AT,
    updated_at: AT,
    archived: false,
    document,
  };
  return {
    list: vi.fn(async () => [
      {
        ...source,
        identity: document.identity,
        runtime: document.runtime,
        provenance: document.provenance,
      },
    ]),
    get: vi.fn(async () => source),
    create: vi.fn(async (id) => ({ profile_id: id, revision: 1, state_revision: 1 })),
    revise: vi.fn(),
    archive: vi.fn(),
    duplicate: vi.fn(),
    compare: vi.fn(),
  };
}

const nativeApi: NativeAssetsApi = { sources: async () => [], catalog: vi.fn() };
function inventoryApi(): InventoryApi {
  return { get: vi.fn() };
}

async function mount(props: Partial<Parameters<typeof App>[0]> = {}) {
  const { viki, socket } = fakeViki();
  const shell = fakeShellApi({
    settings: settingsFixture({ "onboarding.completed": true }),
    workspaces: {
      ...listingFixture([workspaceFixture()]),
      active_id: FAKE_WORKSPACE_ID,
      chat_only: false,
    },
  });
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(
      <App viki={viki} rest={fakeRest()} durable={fakeDurable()} shell={shell} {...props} />,
    );
    socket.open();
  });
  return { ...result, viki, socket };
}

async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element);
  });
}
test("available Capabilities navigation renders four tabs and preserves the existing shell", async () => {
  const inventory = inventoryApi();
  const { container } = await mount({ inventoryApi: inventory });
  await click(
    within(screen.getByRole("navigation", { name: "Navigation and sessions" })).getByRole(
      "button",
      { name: "Capabilities" },
    ),
  );
  const hub = screen.getByRole("region", { name: "Capabilities" });
  expect(
    within(hub)
      .getAllByRole("tab")
      .map((tab) => tab.textContent),
  ).toEqual(["Skills", "Subagents", "Tools", "Plugins"]);
  expect(
    within(screen.getByRole("navigation", { name: "Navigation and sessions" }))
      .getByRole("button", { name: "Capabilities" })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Capabilities" }));
  expect(container.querySelector('[data-region="left-rail"]')).not.toBeNull();
  expect(container.querySelector('[data-region="conversation"]')).toBeNull();
  expect(
    screen.getByText("Native skill discovery is unavailable in this environment."),
  ).toBeTruthy();
  expect(inventory.get).not.toHaveBeenCalled();
  await click(
    within(screen.getByRole("navigation", { name: "Navigation and sessions" })).getByRole(
      "button",
      { name: "Chat" },
    ),
  );
  expect(container.querySelector('[data-region="conversation"]')).not.toBeNull();
});

test("restoration requires a capability client and the sidebar includes the hub", async () => {
  sessionStorage.setItem("viki.view", JSON.stringify({ view: "capabilities" }));
  await mount({ inventoryApi: inventoryApi() });
  expect(screen.getByRole("region", { name: "Capabilities" })).toBeTruthy();
  const navigation = within(screen.getByRole("navigation", { name: "Navigation and sessions" }));
  expect(navigation.getByRole("button", { name: "Capabilities" })).toBeTruthy();
  await click(navigation.getByRole("button", { name: "Chat" }));
  expect(screen.queryByRole("region", { name: "Capabilities" })).toBeNull();
  cleanup();
  sessionStorage.setItem("viki.view", JSON.stringify({ view: "capabilities" }));
  const { container } = await mount();
  expect(
    within(screen.getByRole("navigation", { name: "Navigation and sessions" })).queryByRole(
      "button",
      { name: "Capabilities" },
    ),
  ).toBeNull();
  expect(container.querySelector('[data-region="conversation"]')).not.toBeNull();
});

const CHAT_A = "aaaaaaaa-0000-4000-8000-000000000001";
const CHAT_B = "bbbbbbbb-0000-4000-8000-000000000002";
const running = (socket: FakeSocket, seq: number) =>
  socket.receive({
    v: 2,
    type: "vault.sessions",
    session_id: "",
    generation: GENERATION,
    request_id: "",
    seq,
    data: { others: [], live: [CHAT_A, CHAT_B] },
  });
const shownChat = () =>
  screen.getByRole<HTMLSelectElement>("combobox", { name: "Running chat" }).value;
const twoChats = () =>
  fakeRest({
    sessions: [
      sessionRow({ session_id: CHAT_A, title: "Alpha chat" }),
      sessionRow({ session_id: CHAT_B, title: "Beta chat" }),
    ],
  });
const reads = (): InventoryApi => ({ get: vi.fn(() => new Promise<never>(() => {})) });

test("Capabilities opens on the chat you were in, not the last running one", async () => {
  const { socket } = await mount({ rest: twoChats(), inventoryApi: reads() });
  // The first report makes the window open both chats, and the fixture's idle snapshot retracts
  // them. The second report stands.
  await act(async () => running(socket, 1));
  await act(async () => running(socket, 2));
  const navigation = within(screen.getByRole("navigation", { name: "Navigation and sessions" }));
  await click(navigation.getByRole("button", { name: /^Alpha chat/ }));
  await click(navigation.getByRole("button", { name: "Capabilities" }));
  expect(shownChat()).toBe(CHAT_A);
});

test("after a reload, Capabilities settles on the chat you were in", async () => {
  sessionStorage.setItem("viki.view", JSON.stringify({ view: "capabilities" }));
  sessionStorage.setItem("viki.selected", CHAT_A);
  // Manual replies: each snapshot lands after the live list, as it does from a real server.
  const socket = new FakeSocket(false);
  const viki = createViki({
    url: "ws://127.0.0.1:8765/ws",
    token: "tok",
    createSocket: () => socket,
  });
  viki.client.connect();
  await mount({ viki, rest: twoChats(), inventoryApi: reads() });
  await act(async () => {
    socket.open();
    running(socket, 1);
  });
  const live = snapshotData();
  live.state.live = true;
  await act(async () => socket.synchronize(CHAT_B, GENERATION, 0, live));
  await act(async () => socket.synchronize(CHAT_A, GENERATION, 0, live));
  expect(shownChat()).toBe(CHAT_A);
});

test("native management opens Subagents inside Capabilities", async () => {
  await mount({ profileApi: profileApi(), nativeAssetsApi: nativeApi });
  await click(
    within(screen.getByRole("navigation", { name: "Navigation and sessions" })).getByRole(
      "button",
      { name: "Capabilities" },
    ),
  );
  await click(screen.getByRole("button", { name: "Manage native capabilities" }));
  expect(screen.getByRole("tab", { name: "Subagents" }).getAttribute("aria-selected")).toBe("true");
});

test("optional view sidebar uses docked resize controls or the same narrow drawer", () => {
  const props = {
    topBar: null,
    leftRail: null,
    header: null,
    messages: null,
    composer: null,
    rightRail: null,
    statusBar: null,
    view: <h1>Hub</h1>,
  };
  const { container, rerender } = render(
    <Shell {...props} viewSidebar={<span>Session sidebar</span>} />,
  );
  expect(screen.getByRole("separator", { name: "Resize left rail" })).toBeTruthy();
  expect(screen.getByText("Session sidebar")).toBeTruthy();
  rerender(
    <Shell
      {...props}
      viewSidebar={<span>Session sidebar</span>}
      layout={{ leftDocked: false, rightDocked: false }}
      rails={{ drawer: "left", onClose: vi.fn() }}
    />,
  );
  expect(screen.getByRole("dialog", { name: "Sessions and agents" })).toBeTruthy();
  expect(screen.queryByRole("separator")).toBeNull();
  expect(container.querySelector('[data-region="conversation"]')).toBeNull();
});
