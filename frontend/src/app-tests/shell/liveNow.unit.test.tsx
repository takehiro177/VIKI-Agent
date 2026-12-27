/**
 * App-level wiring for Live now: the window's live sessions become rows above the session list and
 * leave the list while they show there; the chat on screen keeps the place it had when it came on
 * screen, and joins Live now when it asks; Open, Stop, Close session and the rest of a chat's menu
 * go through the same paths as the list's own; both drawer buttons show the one count of what needs
 * the user; Kanban's Open chat opens the run's session.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import {
  type FakeSocket,
  fakeRest,
  fakeViki,
  GENERATION,
  sessionRow,
} from "../../accept/m3b/fakes";
import type {
  SessionMetadata,
  SessionMetadataApi,
  SessionMetadataPatch,
} from "../../clients/conversations/sessionMetadataApi";
import type { BotCardRun, BotRow, BotsApi } from "../../clients/messaging/botsApi";
import { blankProfileDocument, type ProfileApi } from "../../clients/profiles/profileApi";
import {
  type ProfileLaunchApi,
  ProfileLaunchApiError,
} from "../../clients/profiles/profileLaunchApi";
import type { Envelope, EventMap, ModelOption } from "../../protocol";
import type { VaultApi } from "../../state/vaultApi";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  deferredShellApi,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";

beforeEach(() => {
  window.sessionStorage.clear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const MODELS: ModelOption[] = [{ value: "sonnet", label: "Sonnet", description: "" }];
/** Long before any test runs, so a finished turn ended before the window last showed its chat. */
const PAST = "2025-01-01T10:00:00.000Z";

function frame<K extends keyof EventMap>(
  sessionId: string,
  seq: number,
  type: K,
  data: EventMap[K],
): Envelope {
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type,
    session_id: sessionId,
    seq,
    data,
  } as Envelope;
}

function started(socket: FakeSocket, sessionId: string, seq: number): void {
  act(() =>
    socket.receive(
      frame(sessionId, seq, "session.started", {
        model: "sonnet",
        mode: "auto",
        effort: "low",
        commands: [],
        agents: [],
        models: MODELS,
        cli_version: "2.1.259",
        resumed: true,
      }),
    ),
  );
}

function run(socket: FakeSocket, sessionId: string, seq: number): void {
  act(() =>
    socket.receive(frame(sessionId, seq, "user.message", { text: "go", command: "", at: PAST })),
  );
  act(() =>
    socket.receive(frame(sessionId, seq + 1, "text.delta", { block_id: `b${seq}`, text: "On it" })),
  );
}

function finish(socket: FakeSocket, sessionId: string, seq: number, text = "All done."): void {
  act(() => socket.receive(frame(sessionId, seq, "text.done", { block_id: `d${seq}`, text })));
  act(() =>
    socket.receive(
      frame(sessionId, seq + 1, "turn.done", {
        status: "success",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
        context_percent: null,
        duration_ms: 1000,
      }),
    ),
  );
}

function fail(socket: FakeSocket, sessionId: string, seq: number): void {
  act(() =>
    socket.receive(
      frame(sessionId, seq, "turn.done", {
        status: "error",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
        context_percent: null,
        duration_ms: 1000,
      }),
    ),
  );
}

/** As in runningWork.unit.test.tsx: the second identical report keeps the sessions live. */
function makeLive(socket: FakeSocket, ids: string[]): void {
  for (const seq of [1, 2])
    act(() =>
      socket.receive({
        v: 2,
        generation: GENERATION,
        request_id: "",
        type: "vault.sessions",
        session_id: "",
        seq,
        data: { others: [], live: ids },
      }),
    );
}

/** Answers `(min-width: Npx)` for a window `width` wide: 400 makes both rails drawers. */
function stubViewport(width: number): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: width >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

function mount(over: Partial<AppProps> = {}) {
  const { viki, socket } = fakeViki();
  const rest = fakeRest({
    sessions: [
      sessionRow({ session_id: A, title: "Alpha" }),
      sessionRow({ session_id: B, title: "Beta" }),
    ],
  });
  const view = render(<App viki={viki} rest={rest} durable={fakeDurable()} {...over} />);
  act(() => socket.open());
  return { ...view, viki, socket };
}

/** A profile client gives the rail an Agents destination: a view other than Chat to go to. */
const agentsRail = (): Partial<AppProps> => ({
  profileApi: {
    list: vi.fn().mockResolvedValue([]),
    get: vi.fn(),
    create: vi.fn(),
    revise: vi.fn(),
    archive: vi.fn(),
    duplicate: vi.fn(),
    compare: vi.fn(),
  } satisfies ProfileApi,
});

const rail = () => within(screen.getByRole("navigation", { name: "Navigation and sessions" }));
const liveRow = (id: string) =>
  document.querySelector<HTMLElement>(`[data-live-key="session:${id}"]`);
const listRow = (id: string) =>
  document.querySelector<HTMLElement>(`.rail-sessions [data-session-id="${id}"]`);
const title = () => document.querySelector(".conversation-title")?.textContent;

async function openFromList(id: string): Promise<void> {
  await act(async () => {
    fireEvent.click(document.querySelector(`.sess[data-session-id="${id}"]`) as Element);
  });
}

async function openFromLiveNow(id: string): Promise<void> {
  const row = liveRow(id);
  if (!row) throw new Error(`no Live now row for ${id}`);
  await act(async () => {
    fireEvent.click(row.querySelector(".live-now-open") as Element);
  });
}

async function goTo(destination: RegExp): Promise<void> {
  await act(async () => {
    fireEvent.click(rail().getByRole("button", { name: destination }));
  });
}

/** A permission request, and the answer that closes it: both name the same native request. */
const native_request = {
  runtime_id: GENERATION,
  request_id: "44444444-4444-4444-8444-444444444444",
  turn_id: "55555555-5555-4555-8555-555555555555",
};
function ask(socket: FakeSocket, sessionId: string, seq: number): void {
  const request = frame(sessionId, seq, "permission.requested", {
    tool_use_id: "tu-1",
    kind: "tool",
    tool: "Write",
    summary: "notes/plan.md",
    question: "",
    reason: "",
    agent: "",
    plan: "",
  });
  act(() => socket.receive({ ...request, native_request }));
}
function answered(socket: FakeSocket, sessionId: string, seq: number): void {
  const answer = frame(sessionId, seq, "request.answered", { tool_use_id: "tu-1" });
  act(() => socket.receive({ ...answer, native_request }));
}

const groupOf = (id: string) =>
  liveRow(id)?.closest("[data-group]")?.getAttribute("data-group") ?? null;

function openChatMenu(id: string): void {
  const trigger = liveRow(id)?.querySelector<HTMLElement>(".sess-menu");
  if (!trigger) throw new Error(`no chat menu on the Live now row for ${id}`);
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
}

/** Opens a Live now row's ⋯ menu as LiveNow.unit.test.tsx does: Radix opens on ArrowDown. */
function openMenu(rowTitle: string): void {
  const trigger = screen.getByRole("button", { name: `Actions for ${rowTitle}` });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
}

const sentOf = (socket: FakeSocket, type: string, id: string) =>
  socket.sent.filter((message) => message.type === type && message.session_id === id);

const tabIds = () =>
  [...document.querySelectorAll(".session-tab-select")].map((tab) =>
    tab.id.replace("session-tab-", ""),
  );

test("Live now lists the window's live sessions; Stop interrupts a running chat and Open selects it", async () => {
  const { socket } = mount();
  makeLive(socket, [A, B]);
  started(socket, A, 1);
  run(socket, A, 2);
  started(socket, B, 1);
  ask(socket, B, 2);

  const live = await screen.findByRole("region", { name: "Live list" });
  expect(
    within(live)
      .getAllByRole("heading")
      .map((head) => head.textContent),
  ).toEqual(["Needs you 1", "Working 1"]);
  // Needs you comes first, whatever the titles say.
  expect(
    [...live.querySelectorAll("[data-live-key]")].map((row) => row.getAttribute("data-live-key")),
  ).toEqual([`session:${B}`, `session:${A}`]);
  expect(liveRow(B)?.getAttribute("data-state")).toBe("needs");
  expect(liveRow(B)?.textContent).toContain("Wants to write notes/plan.md");
  expect(liveRow(A)?.getAttribute("data-state")).toBe("working");
  expect(liveRow(A)?.textContent).toContain("Writing");

  socket.sent.length = 0;
  openMenu("Alpha");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Stop" }));
  await waitFor(() => expect(sentOf(socket, "turn.interrupt", A)).toHaveLength(1));

  await openFromLiveNow(A);
  await waitFor(() => expect(title()).toBe("Alpha"));
});

test("a reply that finished since the chat was last shown is Done until the chat is opened", async () => {
  const { socket } = mount(agentsRail());
  makeLive(socket, [A]);
  started(socket, A, 1);
  run(socket, A, 2);
  finish(socket, A, 4, "All tests pass.");

  await waitFor(() => expect(liveRow(A)?.getAttribute("data-state")).toBe("done"));
  expect(liveRow(A)?.textContent).toContain("All tests pass.");

  await openFromLiveNow(A);
  await waitFor(() => expect(title()).toBe("Alpha"));
  // Seen and on screen: it holds its place as Ready until the user leaves it.
  expect(liveRow(A)?.getAttribute("data-state")).toBe("ready");

  await goTo(/^Agents/);
  expect(liveRow(A)).toBeNull();
  expect(listRow(A)).not.toBeNull();
});

test("the rail lists no At a glance, and a stored view of glance opens Chat", async () => {
  window.sessionStorage.setItem("viki.view", JSON.stringify({ view: "glance" }));
  mount();
  await settled();
  expect(rail().queryByRole("button", { name: /At a glance/ })).toBeNull();
  expect(rail().getByRole("button", { name: "Chat" }).getAttribute("aria-current")).toBe("page");
  expect(screen.queryByRole("heading", { level: 1, name: "At a glance" })).toBeNull();
});

test("a held chat that works while another is on screen leaves the list for Live now, and comes back once seen", async () => {
  const { socket } = mount();
  await settled();
  makeLive(socket, [A, B]);
  await openFromList(B);
  started(socket, A, 1);
  run(socket, A, 2);

  expect(liveRow(A)?.getAttribute("data-state")).toBe("working");
  expect(listRow(A)).toBeNull();
  expect(listRow(B)).not.toBeNull();

  finish(socket, A, 4);
  expect(liveRow(A)?.getAttribute("data-state")).toBe("done");
  expect(listRow(A)).toBeNull();

  // Opened from Live now, it stays there as Ready while it is on screen.
  await openFromLiveNow(A);
  await waitFor(() => expect(title()).toBe("Alpha"));
  expect(liveRow(A)?.getAttribute("data-state")).toBe("ready");
  expect(listRow(A)).toBeNull();

  await openFromList(B);
  expect(liveRow(A)).toBeNull();
  expect(listRow(A)).not.toBeNull();
});

test("the chat on screen keeps the place it had when it came on screen", async () => {
  const { socket } = mount(agentsRail());
  await settled();
  makeLive(socket, [A, B]);

  // Opened from the list: it keeps its list row while its turn runs and ends.
  await openFromList(A);
  run(socket, A, 1);
  expect(listRow(A)).not.toBeNull();
  expect(liveRow(A)).toBeNull();
  finish(socket, A, 3);
  expect(listRow(A)).not.toBeNull();
  expect(liveRow(A)).toBeNull();

  // In another view no chat is on screen, so a working chat shows in Live now.
  await goTo(/^Agents/);
  expect(liveRow(A)).toBeNull();
  run(socket, A, 5);
  expect(liveRow(A)?.getAttribute("data-state")).toBe("working");
  expect(listRow(A)).toBeNull();

  // Opened from Live now, it stays there, as Ready once its turn ends.
  await openFromLiveNow(A);
  await waitFor(() => expect(title()).toBe("Alpha"));
  expect(liveRow(A)).not.toBeNull();
  expect(listRow(A)).toBeNull();
  finish(socket, A, 7);
  expect(liveRow(A)?.getAttribute("data-state")).toBe("ready");
  expect(listRow(A)).toBeNull();

  // Away and back through the rail: it had no Live now row when it came back, so it is listed.
  await goTo(/^Agents/);
  expect(liveRow(A)).toBeNull();
  await goTo(/^Chat$/);
  await waitFor(() => expect(title()).toBe("Alpha"));
  run(socket, A, 9);
  expect(listRow(A)).not.toBeNull();
  expect(liveRow(A)).toBeNull();
});

test("a chat opened from the list joins Live now when it asks, and stays there until another is opened", async () => {
  const { socket } = mount();
  await settled();
  makeLive(socket, [A, B]);
  await openFromList(A);
  run(socket, A, 1);
  expect(liveRow(A)).toBeNull();

  ask(socket, A, 3);
  expect(groupOf(A)).toBe("needs");
  expect(listRow(A)).toBeNull();
  answered(socket, A, 4);
  expect(groupOf(A)).toBe("working");
  finish(socket, A, 5);
  expect(groupOf(A)).toBe("done");
  expect(listRow(A)).toBeNull();

  await openFromList(B);
  expect(liveRow(A)).toBeNull();
  expect(listRow(A)).not.toBeNull();
});

test("a failed chat opened from Live now stays under Needs you until another is opened", async () => {
  const { socket } = mount();
  await settled();
  makeLive(socket, [A, B]);
  started(socket, A, 1);
  run(socket, A, 2);
  fail(socket, A, 4);
  expect(groupOf(A)).toBe("needs");

  // Opening it is reading its error, so it is no longer unseen; its row stays where it was.
  await openFromLiveNow(A);
  await waitFor(() => expect(title()).toBe("Alpha"));
  expect(groupOf(A)).toBe("needs");
  expect(screen.getByRole("heading", { name: "Needs you 1" })).toBeTruthy();

  await openFromList(B);
  expect(liveRow(A)).toBeNull();
});

test("Open from another view shows the chat; in a narrow window it closes the drawer", async () => {
  stubViewport(400);
  const { socket } = mount(agentsRail());
  await settled();
  makeLive(socket, [A]);
  started(socket, A, 1);
  run(socket, A, 2);

  fireEvent.click(screen.getByRole("button", { name: "Sessions and agents" }));
  let drawer = screen.getByRole("dialog", { name: "Sessions and agents" });
  await act(async () => {
    fireEvent.click(within(drawer).getByRole("button", { name: /^Agents/ }));
  });
  expect(await screen.findByRole("heading", { level: 1, name: "Agents" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Sessions and agents" }));
  drawer = screen.getByRole("dialog", { name: "Sessions and agents" });
  const row = drawer.querySelector(`[data-live-key="session:${A}"] .live-now-open`);
  if (!row) throw new Error("no Live now row in the drawer");
  await act(async () => {
    fireEvent.click(row);
  });
  expect(screen.queryByRole("dialog")).toBeNull();
  await waitFor(() => expect(title()).toBe("Alpha"));
});

test("an answer a chat wrote by itself is Done until it has been on screen", async () => {
  const { socket } = mount();
  await settled();
  makeLive(socket, [A, B]);
  await openFromList(A);
  await openFromList(B);

  // No prompt, so no known end: only the turn that was on screen says it was seen.
  act(() => socket.receive(frame(A, 1, "turn.started", { turn_id: "by-itself" })));
  finish(socket, A, 2);
  await waitFor(() => expect(liveRow(A)?.getAttribute("data-state")).toBe("done"));

  await openFromLiveNow(A);
  await openFromList(B);
  expect(liveRow(A)).toBeNull();
});

test("a Done row has no Stop in its actions menu, a working row has, and both keep Close session", async () => {
  const { socket } = mount();
  makeLive(socket, [A, B]);
  started(socket, A, 1);
  run(socket, A, 2);
  started(socket, B, 1);
  run(socket, B, 2);
  finish(socket, B, 4);
  await waitFor(() => expect(liveRow(B)?.getAttribute("data-state")).toBe("done"));
  expect(liveRow(A)?.getAttribute("data-state")).toBe("working");

  openMenu("Alpha");
  expect(await screen.findByRole("menuitem", { name: "Stop" })).toBeTruthy();
  expect(screen.getByRole("menuitem", { name: "Close session" })).toBeTruthy();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("menuitem")).toBeNull());

  openMenu("Beta");
  expect(await screen.findByRole("menuitem", { name: "Close session" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Stop" })).toBeNull();
});

test("Close session from Live now closes the chat and its tab", async () => {
  const organization: SessionMetadataApi = {
    list: async () => [],
    patch: async () => {
      throw new Error("unused");
    },
    remove: async () => true,
  };
  const { socket } = mount({ organization });
  await settled();
  makeLive(socket, [A, B]);
  await openFromList(A);
  await openFromList(B);
  expect(tabIds()).toEqual([A, B]);
  run(socket, A, 1);
  expect(liveRow(A)?.getAttribute("data-state")).toBe("working");

  socket.sent.length = 0;
  openChatMenu(A);
  await act(async () => {
    fireEvent.click(await screen.findByRole("menuitem", { name: "Close session" }));
  });
  await settled();
  expect(sentOf(socket, "session.close", A)).toHaveLength(1);
  expect(tabIds()).toEqual([B]);
  expect(liveRow(A)).toBeNull();
});

test("a live chat's menu is the one its row in the list has, with Stop while a reply runs", async () => {
  const patch = vi.fn(
    async (session_id: string, revision: number, change: SessionMetadataPatch) =>
      ({
        session_id,
        revision: revision + 1,
        title: "",
        pinned: false,
        archived: false,
        ...change,
      }) satisfies SessionMetadata,
  );
  const { socket } = mount({
    organization: { list: async () => [], patch, remove: async () => true },
  });
  await settled();
  makeLive(socket, [A]);
  started(socket, A, 1);
  run(socket, A, 2);

  openChatMenu(A);
  const items = (await screen.findAllByRole("menuitem")).map((item) => item.textContent);
  expect(items[0]).toBe("Stop");
  expect(items).toEqual(
    expect.arrayContaining(["Rename…", "Pin", "Mark as unread", "Archive", "Close session"]),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
  });
  expect(patch.mock.calls.map(([id, , change]) => [id, change])).toEqual([[A, { pinned: true }]]);
  // Still the row that works; only its place in the dated list will differ.
  expect(groupOf(A)).toBe("working");
});

test("a finished chat marked as waiting for tests stands in the dated list until it works again", async () => {
  const { socket } = mount({
    organization: { list: async () => [], patch: vi.fn(), remove: async () => true },
  });
  await settled();
  makeLive(socket, [A]);
  started(socket, A, 1);
  run(socket, A, 2);
  openChatMenu(A);
  expect((await screen.findAllByRole("menuitem"))[0]?.textContent).toBe("Stop");
  expect(screen.queryByRole("menuitem", { name: "Mark as waiting for tests" })).toBeNull();
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });

  finish(socket, A, 3);
  expect(groupOf(A)).toBe("done");
  openChatMenu(A);
  const mark = await screen.findByRole("menuitem", { name: "Mark as waiting for tests" });
  await act(async () => {
    fireEvent.click(mark);
  });
  expect(liveRow(A)).toBeNull();
  expect(listRow(A)?.textContent).toContain("Test queue");

  run(socket, A, 5);
  expect(groupOf(A)).toBe("working");
});

test("in a narrow window both drawer buttons show the one count of what needs the user", async () => {
  stubViewport(400);
  const { socket } = mount();
  await settled();
  makeLive(socket, [A, B]);
  started(socket, A, 1);
  run(socket, A, 2);
  const toggle = screen.getByRole("button", { name: "Sessions and agents" });
  expect(toggle.querySelector(".rail-toggle-dot")).toBeNull();

  // A failed turn the user has not seen: one row that needs the user.
  started(socket, B, 1);
  run(socket, B, 2);
  fail(socket, B, 4);
  await waitFor(() => expect(toggle.querySelector(".rail-toggle-dot")).not.toBeNull());
  const described = toggle.getAttribute("aria-describedby");
  expect(described ? document.getElementById(described)?.textContent : null).toBe(
    "1 waiting for you",
  );
  // A stopped chat has no request, and the right button counts it all the same.
  expect(screen.getByRole("button", { name: "VIKI panel" }).getAttribute("title")).toBe(
    "1 waiting for you",
  );
});

test("the landing still lists a chat that is in Live now", async () => {
  // A capabilities client is what lets the landing offer recent chats.
  const { socket } = mount({ inventoryApi: { get: vi.fn() } });
  await settled();
  makeLive(socket, [A]);
  started(socket, A, 1);
  run(socket, A, 2);
  expect(liveRow(A)).not.toBeNull();
  expect(listRow(A)).toBeNull();
  expect(document.querySelector(`[data-landing-session-id="${A}"]`)).not.toBeNull();
});

test("a recovery window shows no Live now", async () => {
  const deferred = deferredShellApi();
  const shell = fakeShellApi({ settings: settingsFixture({ "onboarding.completed": true }) });
  shell.capabilities = deferred.capabilities;
  const { socket } = mount({ shell });
  await settled();
  makeLive(socket, [A]);
  started(socket, A, 1);
  run(socket, A, 2);
  expect(liveRow(A)).not.toBeNull();

  const recovery = capabilitiesFixture({
    app: { mode: "recovery" },
    storage: { state: "unavailable", reason: "busy" },
  });
  expect(deferred.pending.length).toBeGreaterThan(0);
  await act(async () => {
    for (const read of deferred.pending) read.resolve(recovery);
  });
  expect(document.querySelector(".recovery-view")).not.toBeNull();
  expect(document.querySelector(".live-now")).toBeNull();
  expect(document.querySelector("[data-live-key]")).toBeNull();
});

function kanbanWith(status: string, over: Partial<BotCardRun>): Partial<AppProps> {
  const BOT = "00000000-0000-4000-8000-000000000001";
  const PROFILE = "00000000-0000-4000-8000-000000000002";
  const STAMP = "2026-10-14T00:00:00.000Z";
  const identity = { ...blankProfileDocument().identity, name: "Planner" };
  const cardRun: BotCardRun = {
    ref: "kanban/w.md",
    kind: "task",
    review_key: null,
    fixes: 0,
    state: "live",
    started_at: STAMP,
    ended_at: null,
    session_id: A,
    ...over,
  };
  const bot = {
    bot_id: BOT,
    profile_id: PROFILE,
    workspace_id: FAKE_WORKSPACE_ID,
    chat_session_id: "00000000-0000-4000-8000-000000000003",
    state_revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    profile: { revision: 1, archived: false, identity },
    workspace: { name: "My notes", policy: "ordinary", active: true },
    chat: { profile_revision: 1, started: false, archived: false },
    routine_ids: [],
    delivery: { enabled: false, available: false, reason: "not_connected" },
    latest_delivery: null,
    card_runs: [cardRun],
  } as BotRow;
  const pending = () => new Promise<never>(() => {});
  const botsApi = {
    groups: vi.fn().mockResolvedValue({ threads: [] }),
    removeGroup: vi.fn(),
    threads: vi.fn().mockResolvedValue({ bot_id: BOT, threads: [], has_more: false }),
    list: vi.fn().mockResolvedValue({
      bots: [bot],
      scheduler: { state: "running", attended: true, paused: false },
    }),
    get: vi.fn().mockResolvedValue({ bot, chat_status: { state: "prepared", blockers: [] } }),
    create: vi.fn(),
    chat: vi.fn(pending),
    newChat: vi.fn(),
    setDelivery: vi.fn(),
    remove: vi.fn(),
    reset: vi.fn(),
  } satisfies BotsApi;
  const profileApi: ProfileApi = {
    list: vi.fn().mockResolvedValue([]),
    get: vi.fn(pending),
    create: vi.fn(pending),
    revise: vi.fn(pending),
    archive: vi.fn(pending),
    duplicate: vi.fn(pending),
    compare: vi.fn(pending),
  };
  const profileLaunchApi: ProfileLaunchApi = {
    capabilities: vi.fn(),
    models: vi.fn().mockResolvedValue({ models: [] }),
    prepare: vi.fn(),
    inspect: vi.fn(() => Promise.reject(new ProfileLaunchApiError(404, "not_found"))),
  };
  const vaultApi = {
    entries: vi.fn().mockResolvedValue({
      entries: [{ ref: "kanban/w.md", title: "w" }],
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
          display_title: "Card W",
          title_source: "title",
          tags: [],
          type: "card",
          status,
        },
      })),
      partial: false,
      partial_reasons: [],
      read_bytes: refs.length,
      omitted: 0,
    })),
    note: vi.fn(pending),
    backlinks: vi.fn(pending),
    history: vi.fn(pending),
    bookmarks: vi.fn().mockResolvedValue({ bookmarks: [] }),
  } as unknown as VaultApi;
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
  return { shell, botsApi, profileApi, profileLaunchApi, vaultApi };
}

test("a card and its own chat are one row under Needs you: the chat's while it needs the user", async () => {
  const ended = { state: "ended", ended_at: PAST } as const;
  const { socket } = mount(kanbanWith("blocked", ended));
  const CARD = "card:kanban/w.md";
  const needing = () =>
    [...document.querySelectorAll('[data-group="needs"] [data-live-key]')].map((row) =>
      row.getAttribute("data-live-key"),
    );
  await waitFor(() => expect(needing()).toEqual([CARD]));

  makeLive(socket, [A]);
  started(socket, A, 1);
  run(socket, A, 2);
  expect(needing()).toEqual([CARD]);
  ask(socket, A, 4);
  expect(needing()).toEqual([`session:${A}`]);
  // Answered, the chat works on, and the card still waits for its own answer.
  answered(socket, A, 5);
  expect(needing()).toEqual([CARD]);

  fail(socket, A, 6);
  expect(needing()).toEqual([`session:${A}`]);
  // Reading the failed chat does not bring the card back beside it.
  await openFromLiveNow(A);
  expect(needing()).toEqual([`session:${A}`]);
});

test("Kanban's Open chat opens the run's session in Chat", async () => {
  const RUN_CHAT = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const { socket } = mount(kanbanWith("working", { session_id: RUN_CHAT }));
  await settled();
  await goTo(/^Kanban$/);
  await settled();
  const open = await screen.findByRole("button", { name: "Open Planner's chat" });
  socket.sent.length = 0;
  await act(async () => {
    fireEvent.click(open);
  });
  expect(screen.queryByRole("heading", { level: 1, name: "Kanban" })).toBeNull();
  expect(sentOf(socket, "session.open", RUN_CHAT)).toHaveLength(1);
});

test("an idle chat that keeps its Live now place can be marked as waiting for tests there", async () => {
  const { socket } = mount({
    organization: { list: async () => [], patch: vi.fn(), remove: async () => true },
  });
  await settled();
  makeLive(socket, [A]);
  started(socket, A, 1);
  run(socket, A, 2);
  openChatMenu(A);
  await screen.findByRole("menuitem", { name: "Stop" });
  expect(screen.queryByRole("menuitem", { name: "Mark as waiting for tests" })).toBeNull();
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  finish(socket, A, 4, "All tests pass.");
  await openFromLiveNow(A);
  expect(liveRow(A)?.getAttribute("data-state")).toBe("ready");

  openChatMenu(A);
  fireEvent.click(await screen.findByRole("menuitem", { name: "Mark as waiting for tests" }));
  // The mark is drawn in the dated list, so the chat goes there.
  await waitFor(() => expect(liveRow(A)).toBeNull());
  expect(listRow(A)?.textContent).toContain("Test queue");
});
