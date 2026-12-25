/**
 * Shared Bot thread tabs (`b1`..`b20`) as App routes them, before a thread pane draws its body.
 * A thread tab names no chat: neither its tab id nor its thread's id may reach a chat sink, since
 * the server creates and starts a chat for a session id it does not know. Every case seeds the
 * layout through the window's own `viki.panes` text (format v4) and drives one way in (the
 * restore, a click, Alt+digit, Ctrl+digit, closing the tab beside it, a pointer press in its pane,
 * each item of its tab menu, a drop) and then checks every sink: no `session.open` frame, no REST
 * or durable call, no stored `viki.selected` and no session-window request for either id. The
 * selected chat is read off the rail's selected row.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps, focusedThreadTabOf, frontThreadTabOf } from "../../App";
import { FakeSocket, fakeRest, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { KeySpec, SettingsView } from "../../clients/app/shellApi";
import type { InventoryApi } from "../../clients/conversations/inventoryApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import type { SessionWindowsApi } from "../../clients/conversations/sessionWindowsApi";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type {
  SavedBotThread,
  SavedThreadMessage,
  SavedThreadState,
} from "../../clients/messaging/botThreadGroups";
import { blankProfileDocument, type ProfileApi } from "../../clients/profiles/profileApi";
import type {
  PreparedProfilePreview,
  ProfileLaunchApi,
} from "../../clients/profiles/profileLaunchApi";
import { CHAT_DRAG_TYPE } from "../../components/Panes/paneDrop";
import { t, tf } from "../../i18n/t";
import { parseLayout, serializeLayout } from "../../state/paneFormat";
import {
  focusedGroup,
  focusGroup,
  moveTab,
  openTab,
  openThread,
  type PaneGroup,
  type PaneLayout,
  groups as paneGroups,
  singlePane,
} from "../../state/panes";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import { createViki } from "../../state/viki";
import { type FakeDurable, fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
/** The shared thread's own id: a canonical UUID, the same shape as a chat's session id. */
const T = "77777777-7777-4777-8777-777777777777";
/** A second shared thread, for the cases that put two side by side. */
const T2 = "88888888-8888-4888-8888-888888888888";
const TAB = "b1";
const TAB2 = "b2";
const BOT = "00000000-0000-4000-8000-000000000101";
const PROFILE = "00000000-0000-4000-8000-000000000102";
const STAMP = "2026-10-14T00:00:00.000Z";

/** The viewport width `matchMedia` answers for: wide enough to dock both rails (1440), so panes
 * sit side by side and a new one may open; a case may narrow it before it mounts. */
let viewport = 1440;

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  viewport = 1440;
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: viewport >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
  window.localStorage.clear();
});

function organization(): SessionMetadataApi {
  return {
    list: async () => [],
    patch: async () => {
      throw new Error("unused");
    },
    remove: async () => true,
  };
}

/** `target` with every method call written to `log` as "name args-json". */
function logged<O extends object>(target: O, log: string[]): O {
  return new Proxy(target, {
    get(object, key, receiver) {
      const value = Reflect.get(object, key, receiver);
      if (typeof value !== "function") return value;
      return (...args: unknown[]) => {
        let text: string;
        try {
          text = JSON.stringify(args);
        } catch {
          text = String(args);
        }
        log.push(`${String(key)} ${text}`);
        return value.apply(object, args);
      };
    },
  });
}

/** `testShell.ts`'s settings fixture has no `layout.panes` key; a case that restores the layout
 * from the setting adds it, as panesSettings.unit.test.tsx does. */
function withPanesKey(view: SettingsView, text: string): SettingsView {
  const spec: KeySpec = {
    scope: "app",
    applies: "now",
    kind: "string",
    allowed: null,
    default: "",
    personal: true,
  };
  return {
    ...view,
    keys: { ...view.keys, "layout.panes": spec },
    values: { ...view.values, "layout.panes": text },
    effective: { ...view.effective, "layout.panes": text },
    sources: { ...view.sources, "layout.panes": "setting" },
  };
}

/** An owner message whose source the fake durable does not hold: its history read is counted, and
 * the thread's history then reads as unavailable. */
function savedMessage(n: number): SavedThreadMessage {
  return {
    id: `message-${n}`,
    at: STAMP,
    member_key: null,
    session_id: B,
    command_id: `command-${n}`,
  };
}

function savedThread(id: string, state: Partial<SavedThreadState>): SavedBotThread {
  return {
    thread_id: id,
    workspace_id: FAKE_WORKSPACE_ID,
    revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    state: {
      title: "",
      phase: "idle",
      members: [{ key: BOT, bot_id: BOT, profile_id: PROFILE, session_id: B, enabled: true }],
      messages: [],
      ...state,
    },
  };
}

interface ThreadClientOptions {
  /** Further saved threads of the vault, after `T`. */
  more?: SavedBotThread[];
  /** `T`'s saved messages. */
  messages?: SavedThreadMessage[];
  /** Leave the vault with no saved thread at all. */
  none?: boolean;
  /** The saved `layout.panes` text. */
  panes?: string;
  /** A second Bot, "Reviewer", that is no member of `T`. */
  extraBot?: boolean;
}

/** A Bots client whose one vault holds the shared thread `T` titled `title`, and what a Bot-aware
 * window needs besides (trimmed from needsYouThread.unit.test.tsx's `setup()`): sending from a
 * thread prepares its Bot's chat through `launch`. */
function threadClients(title: string, options: ThreadClientOptions = {}) {
  const saved = options.none
    ? []
    : [savedThread(T, { title, messages: options.messages ?? [] }), ...(options.more ?? [])];
  const identity = blankProfileDocument().identity;
  const bot: BotRow = {
    bot_id: BOT,
    profile_id: PROFILE,
    workspace_id: FAKE_WORKSPACE_ID,
    chat_session_id: B,
    state_revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    profile: { revision: 1, archived: false, identity: { ...identity, name: "Planner" } },
    workspace: { name: "My notes", policy: "ordinary", active: true },
    chat: { profile_revision: 1, started: false, archived: false },
    routine_ids: [],
    delivery: { enabled: false, available: false, reason: "not_connected" },
    latest_delivery: null,
  };
  const botsApi = {
    groups: vi.fn().mockResolvedValue({ threads: saved }),
    // What the server answers to a save: the same state under the next revision.
    saveGroup: vi.fn(
      async (
        workspaceId: string,
        threadId: string,
        expectedRevision: number,
        state: SavedThreadState,
      ): Promise<SavedBotThread> => ({
        thread_id: threadId,
        workspace_id: workspaceId,
        revision: expectedRevision + 1,
        created_at: STAMP,
        updated_at: STAMP,
        state,
      }),
    ),
    removeGroup: vi.fn(async () => {}),
    threads: vi.fn().mockResolvedValue({ bot_id: BOT, threads: [], has_more: false }),
    list: vi.fn().mockResolvedValue({
      bots: options.extraBot
        ? [
            bot,
            {
              ...bot,
              bot_id: "00000000-0000-4000-8000-000000000201",
              profile_id: "00000000-0000-4000-8000-000000000202",
              chat_session_id: A,
              profile: { ...bot.profile, identity: { ...identity, name: "Reviewer" } },
            },
          ]
        : [bot],
      scheduler: { state: "running", attended: true, paused: false },
    }),
    get: vi.fn().mockResolvedValue({ bot, chat_status: { state: "prepared", blockers: [] } }),
    create: vi.fn(),
    chat: vi.fn(),
    newChat: vi.fn(),
    setDelivery: vi.fn(),
    remove: vi.fn(),
    reset: vi.fn(),
  } satisfies BotsApi;
  const profileApi: ProfileApi = {
    list: vi.fn().mockResolvedValue([]),
    get: vi.fn(),
    create: vi.fn(),
    revise: vi.fn(),
    archive: vi.fn(),
    duplicate: vi.fn(),
    compare: vi.fn(),
  };
  const prepared: PreparedProfilePreview = {
    launchable: true,
    fields: [],
    blockers: [],
    warnings: [],
    prefs: { mode: "default", effort: "high", model: null },
    session_id: B,
    profile_id: PROFILE,
    profile_revision: 1,
    generation: GENERATION,
    workspace_id: FAKE_WORKSPACE_ID,
    workspace_revision: 1,
    policy: "ordinary",
    policy_revision: 1,
    settings_revision: 0,
    runtime: "claude",
    capability_key: "a".repeat(64),
    draft: { key: B, revision: 0, text: "", saved_at: null, attachments: [] },
    identity: { ...identity, name: "Planner", profile_revision: 1 },
    started: false,
  };
  const profileLaunchApi: ProfileLaunchApi = {
    capabilities: vi.fn(),
    models: vi.fn().mockResolvedValue({ models: [] }),
    prepare: vi.fn(async (_profile, _command, sessionId: string) => ({
      ...prepared,
      session_id: sessionId,
      draft: { ...prepared.draft, key: sessionId },
    })),
    // What the server answers for an ordinary chat, which every selected chat is read as first.
    inspect: vi.fn(() => Promise.reject(new Error("not a profile chat"))),
  };
  const workspace = workspaceFixture({ policy: "ordinary" });
  const baseSettings = settingsFixture({ "onboarding.completed": true });
  const shell = fakeShellApi({
    settings:
      options.panes === undefined ? baseSettings : withPanesKey(baseSettings, options.panes),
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
  const props: Pick<AppProps, "shell" | "botsApi" | "profileApi" | "profileLaunchApi"> = {
    shell,
    botsApi,
    profileApi,
    profileLaunchApi,
  };
  return { props, bots: botsApi, launch: profileLaunchApi };
}

interface Sinks {
  /** The durable client under the logging wrapper: its `submissions` are the messages sent. */
  durable: FakeDurable;
  socket: FakeSocket;
  /** REST and durable calls, "name args-json". */
  calls: string[];
  /** Every URL handed to `fetch`. */
  fetched: string[];
  /** Every session id a new window was asked for. */
  windows: string[];
  /** The window's own client, for a case that makes the window hold a chat. */
  viki: ReturnType<typeof createViki>;
}

/** Mounts App on the layout in `viki.panes`, with every sink recorded. */
async function mount(
  extra: Partial<AppProps> = {},
  /** Runs on the durable client before the window renders. */
  prepare: (durable: FakeDurable) => void = () => {},
  /** Further session ids the session listing holds, so a layout may keep a tab for them. */
  listed: readonly string[] = [],
  /** False leaves the socket closed: the case opens it itself (`sinks.socket.open()`). */
  connect = true,
): Promise<Sinks> {
  const socket = new FakeSocket(true);
  const calls: string[] = [];
  const fetched: string[] = [];
  const windows: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      fetched.push(input instanceof Request ? input.url : String(input));
      return new Response("{}", { status: 404 });
    }),
  );
  const sessionWindowsApi: SessionWindowsApi = {
    open: async (sessionId) => {
      windows.push(sessionId);
    },
  };
  const viki = createViki({
    url: "ws://127.0.0.1:8765/ws",
    token: "tok",
    createSocket: () => socket,
  });
  viki.client.connect();
  const durable = fakeDurable();
  prepare(durable);
  render(
    <App
      viki={viki}
      rest={logged(
        fakeRest({
          sessions: [
            sessionRow({ session_id: A, title: "Alpha" }),
            sessionRow({ session_id: B, title: "Beta" }),
            ...listed.map((id) => sessionRow({ session_id: id, title: "Listed" })),
          ],
        }),
        calls,
      )}
      durable={logged(durable, calls)}
      organization={organization()}
      sessionWindowsApi={sessionWindowsApi}
      {...extra}
    />,
  );
  if (connect) act(() => socket.open());
  await settled();
  return { durable, socket, calls, fetched, windows, viki };
}

/** The window holds chat `id` (its `session.open` and the answer already came), and the sink logs
 * start empty again: what a case then checks is only what it does itself. */
async function holdChat(sinks: Sinks, id: string): Promise<void> {
  act(() => sinks.viki.actions.openExistingSession(id));
  await settled();
  sinks.socket.sent.length = 0;
  sinks.calls.length = 0;
  sinks.fetched.length = 0;
}

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

function must(l: PaneLayout | null): PaneLayout {
  if (!l) throw new Error("no room for the thread tab");
  return l;
}

/** One pane: Alpha's tab, then the thread's tab; `active` says which is in front. */
function onePane(active: string): PaneLayout {
  return openTab(must(openThread(openTab(singlePane(), A), T)), active);
}

/** Pane 1 holds Alpha and shows the thread; pane 2 holds Beta and has the focus. */
function twoPanes(): PaneLayout {
  const split = moveTab(openTab(singlePane(), A), B, { group: "g1", zone: "right" });
  return focusGroup(must(openThread(focusGroup(split, "g1"), T)), "g2");
}

function seed(l: PaneLayout, { noThread = false } = {}): void {
  const text = serializeLayout(l);
  // The case is only meaningful on a v4 text that names the thread, unless it is about a thread
  // the layout does not name.
  if (!noThread) expect(JSON.parse(text)).toMatchObject({ v: 4, threads: { [TAB]: T } });
  window.sessionStorage.setItem(PANES_STORAGE_KEY, text);
}

function stored(): PaneLayout {
  const l = parseLayout(window.sessionStorage.getItem(PANES_STORAGE_KEY));
  if (!l) throw new Error("no layout in viki.panes");
  return l;
}

/** The arguments that name the chat a draft save or a submit is keyed by, or null for any other
 * call: `saveDraft(key, …)` and `submitCommand({ session_id, … })`. */
function chatKeyOf(call: string): string | null {
  const space = call.indexOf(" ");
  const name = call.slice(0, space);
  if (name !== "saveDraft" && name !== "submitCommand") return null;
  try {
    const args = JSON.parse(call.slice(space + 1)) as unknown[];
    const first = args[0];
    const key =
      name === "saveDraft" ? first : (first as { session_id?: unknown } | undefined)?.session_id;
    return typeof key === "string" ? key : null;
  } catch {
    return null;
  }
}

/** No chat sink saw a thread tab's id or a thread's id (`also`: ids a case minted). A message sent
 * to a thread carries its id in the prompt text (`Shared Bot thread <id>; message …`), which is
 * how its Bot knows the thread; with `sent` the draft save and the submit that carry it are
 * checked by the chat they are keyed to (never the tab id or the thread's id) and not by their
 * text. */
function expectNoChatSink(
  sinks: Sinks,
  { also = [], sent = false }: { also?: string[]; sent?: boolean } = {},
): void {
  const ids = [TAB, T, ...also];
  // A tab id is matched as a whole JSON string: `b1` also occurs inside other text.
  const needle = (id: string) => (/^b\d+$/.test(id) ? `"${id}"` : id);
  const opened = sinks.socket.sent
    .filter((frame) => frame.type === "session.open")
    .map((frame) => frame.session_id);
  const sentText = JSON.stringify(sinks.socket.sent);
  for (const id of ids) {
    expect(opened).not.toContain(id);
    expect(sentText).not.toContain(needle(id));
  }
  for (const call of sinks.calls) {
    const key = sent ? chatKeyOf(call) : null;
    if (key !== null) {
      expect(ids).not.toContain(key);
      continue;
    }
    // A draft save or submit whose key cannot be read is still checked whole.
    for (const id of ids) expect(call).not.toContain(needle(id));
  }
  for (const url of sinks.fetched) {
    expect(url.split(/[/?#&=]/)).not.toContain(TAB);
    for (const id of ids) expect(url).not.toContain(id);
  }
  expect(sinks.windows).toEqual([]);
  expect(ids).not.toContain(window.sessionStorage.getItem("viki.selected"));
}

const paneSections = () => [...document.querySelectorAll<HTMLElement>("section.conversation.pane")];
const pane = (index: number) => paneSections()[index] as HTMLElement;
const tabIds = (scope: ParentNode = document) =>
  [...scope.querySelectorAll(".session-tab-select")].map((tab) =>
    tab.id.replace("session-tab-", ""),
  );
const tabButton = (id: string) => document.getElementById(`session-tab-${id}`) as HTMLElement;
const tabRow = (id: string) => tabButton(id).closest(".session-tab") as HTMLElement;
/** What follows the selected chat: the rail's selected row. */
const selectedChat = () =>
  document.querySelector(".sess.sess-selected")?.getAttribute("data-session-id") ?? undefined;
/** A thread pane's body, whatever state it draws (loading, missing or the thread). */
const threadBody = (scope: ParentNode = document) => scope.querySelector(".bot-thread-pane");
/** A chat's message boxes; a thread's own box is named after the thread (`threadBoxes`). */
const messageBoxes = (scope: HTMLElement = document.body) =>
  within(scope).queryAllByLabelText("Message");
const threadBoxes = (scope: HTMLElement = document.body) =>
  within(scope).queryAllByRole("textbox", { name: t("bots.thread.prompt") });
const railTab = (name: string) =>
  within(screen.getByRole("tablist", { name: "Right sidebar" })).getByRole("tab", { name });
/** The tab's state mark: `working`, `needs` or none. */
const tabMark = (id: string) =>
  tabRow(id)
    .querySelector(".session-tab-label + .session-tab-mark .state-mark")
    ?.getAttribute("data-state") ?? null;
const rowByTitle = (title: string) =>
  within(screen.getByRole("region", { name: "Bots and their chats" })).getByRole("button", {
    name: new RegExp(`# ${title}`),
  });

async function click(element: Element): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
  await settled();
}

async function key(init: KeyboardEventInit): Promise<void> {
  act(() => {
    fireEvent.keyDown(document.body, init);
  });
  await settled();
}

/** jsdom lays nothing out: give `element` a box. */
function stubRect(element: Element, width: number, height: number): void {
  (element as HTMLElement).getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0 }) as DOMRect;
}

/** The lone pane's row room comes out to `room` (as terminalPanes.unit.test.tsx's `stubRoom`). */
function stubRoom(room: number): void {
  const frame = document.querySelector(".shell-body") as HTMLElement;
  Object.defineProperty(frame, "clientWidth", { configurable: true, value: room + 272 + 1 });
  Object.defineProperty(frame, "clientHeight", { configurable: true, value: 800 });
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

// jsdom's DragEvent carries neither clientX/clientY nor dataTransfer through fireEvent, so a
// plain MouseEvent stands in, as in terminalPanes.unit.test.tsx.
function tabDrag(type: string, x: number, y: number, payload: string): Event {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  const transfer = {
    types: [CHAT_DRAG_TYPE],
    getData: (kind: string) => (kind === CHAT_DRAG_TYPE ? payload : ""),
  };
  Object.defineProperty(event, "dataTransfer", { value: transfer, configurable: true });
  return event;
}

test("a restored thread tab in front opens no chat and selects none; its tab reads Shared thread, has no pin, and its pane draws the loading body and no message box", async () => {
  seed(onePane(TAB));
  const sinks = await mount();

  expect(tabIds()).toEqual([A, TAB]);
  expect(focusedGroup(stored()).active).toBe(TAB);
  expect(tabButton(TAB).querySelector(".session-tab-label")?.textContent).toBe("# Shared thread");
  expect(document.querySelector(`[data-pin-for="${TAB}"]`)).toBeNull();
  expect(document.querySelector(`[data-pin-for="${A}"]`)).not.toBeNull();
  expect(threadBody()).not.toBeNull();
  expect(messageBoxes()).toHaveLength(0);
  expect(selectedChat()).toBeUndefined();
  expectNoChatSink(sinks);
});

test("a thread tab reads its thread's title once the thread store holds the thread", async () => {
  seed(onePane(TAB));
  const sinks = await mount(threadClients("Plan the launch").props);
  await settled();

  expect(tabButton(TAB).querySelector(".session-tab-label")?.textContent).toBe("# Plan the launch");
  expect(threadBody()).not.toBeNull();
  // The thread draws its own message box, never a chat's.
  expect(messageBoxes()).toHaveLength(0);
  expect(threadBoxes()).toHaveLength(1);
  expectNoChatSink(sinks);
});

test("a restored thread tab in front of an unfocused pane is not opened as a chat", async () => {
  seed(twoPanes());
  const sinks = await mount();

  expect(paneSections()).toHaveLength(2);
  expect(threadBody(pane(0))).not.toBeNull();
  expect(messageBoxes(pane(0))).toHaveLength(0);
  expect(messageBoxes(pane(1))).toHaveLength(1);
  expect(selectedChat()).toBe(B);
  expectNoChatSink(sinks);
});

test("a click on the thread tab brings it to front and the selected chat stays", async () => {
  seed(onePane(A));
  const sinks = await mount();
  expect(selectedChat()).toBe(A);

  await click(tabButton(TAB));

  expect(focusedGroup(stored()).active).toBe(TAB);
  expect(threadBody()).not.toBeNull();
  expect(tabButton(TAB).getAttribute("aria-selected")).toBe("true");
  expect(messageBoxes()).toHaveLength(0);
  expect(selectedChat()).toBe(A);
  expectNoChatSink(sinks);

  await click(tabButton(A));
  expect(focusedGroup(stored()).active).toBe(A);
  expect(messageBoxes()).toHaveLength(1);
  expectNoChatSink(sinks);
});

test("Alt+2 brings the thread tab to front and Alt+W closes it, dropping its entry", async () => {
  seed(onePane(A));
  const sinks = await mount();

  await key({ key: "Digit2", code: "Digit2", altKey: true });
  expect(focusedGroup(stored()).active).toBe(TAB);
  expect(selectedChat()).toBe(A);
  expectNoChatSink(sinks);

  await key({ key: "KeyW", code: "KeyW", altKey: true });
  expect(stored().threads).toEqual({});
  expect(tabIds()).toEqual([A]);
  expect(selectedChat()).toBe(A);
  expectNoChatSink(sinks);
});

test("Ctrl+1 to the pane showing the thread focuses that pane and leaves the selected chat", async () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  seed(twoPanes());
  const sinks = await mount();
  expect(selectedChat()).toBe(B);

  await key({ key: "1", code: "Digit1", ctrlKey: true });

  expect(pane(0).hasAttribute("data-focused")).toBe(true);
  expect(stored().focused).toBe("g1");
  expect(selectedChat()).toBe(B);
  expectNoChatSink(sinks);
});

test("closing the selected chat's tab beside the thread tab leaves the thread in front and selects nothing", async () => {
  seed(openTab(must(openThread(singlePane(), T)), A));
  const sinks = await mount();
  expect(tabIds()).toEqual([TAB, A]);
  expect(selectedChat()).toBe(A);

  await click(tabRow(A).querySelector(".session-tab-close") as Element);

  expect(tabIds()).toEqual([TAB]);
  expect(focusedGroup(stored()).active).toBe(TAB);
  expect(threadBody()).not.toBeNull();
  expect(selectedChat()).toBeUndefined();
  expectNoChatSink(sinks);
});

test("a pointer press in the thread's pane focuses it and leaves the selected chat", async () => {
  seed(twoPanes());
  const sinks = await mount();

  await act(async () => {
    fireEvent.pointerDown((threadBody(pane(0)) ?? pane(0)) as Element);
  });
  await settled();

  expect(pane(0).hasAttribute("data-focused")).toBe(true);
  expect(tabButton(TAB).getAttribute("aria-selected")).toBe("true");
  expect(messageBoxes(pane(0))).toHaveLength(0);
  expect(selectedChat()).toBe(B);
  expectNoChatSink(sinks);
});

test("the thread tab's menu has Split right, Split down, Move to pane 2 and Close pane, and no New window", async () => {
  seed(twoPanes());
  const sinks = await mount();

  await click(tabRow(TAB).querySelector('button[aria-label^="Tab actions: "]') as Element);

  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Split right",
    "Split down",
    "Move to pane 2",
    "Close pane",
  ]);
  expectNoChatSink(sinks);
});

test.each([
  ["Split right", { tabs: [[A], [TAB], [B]] }],
  ["Split down", { tabs: [[A], [TAB], [B]] }],
  ["Move to pane 2", { tabs: [[A], [B, TAB]] }],
  ["Close pane", { tabs: [[B]] }],
])("the thread tab's menu item %s routes the tab and touches no chat sink", async (item, want) => {
  seed(twoPanes());
  const sinks = await mount();
  // The split items measure the pane: give it room for two panes on either axis.
  stubRect(document.querySelector('[data-pane="g1"]') as Element, 1000, 800);

  await click(tabRow(TAB).querySelector('button[aria-label^="Tab actions: "]') as Element);
  await click(screen.getByRole("menuitem", { name: item }));

  // One pane left draws its strip in the window's own header, with no pane section.
  const sections = paneSections();
  expect(sections.length ? sections.map((section) => tabIds(section)) : [tabIds()]).toEqual(
    want.tabs,
  );
  expect(stored().threads).toEqual(item === "Close pane" ? {} : { [TAB]: T });
  expect(selectedChat()).toBe(B);
  expectNoChatSink(sinks);
});

test("a thread tab dropped on the pane's right edge moves into a new pane, as a terminal tab does", async () => {
  seed(onePane(TAB));
  const sinks = await mount();
  const main = document.querySelector("main.conversation") as HTMLElement;
  stubRect(main, 1000, 800);
  stubRoom(1000);

  act(() => {
    main.dispatchEvent(tabDrag("dragover", 990, 400, TAB));
  });
  await act(async () => {
    main.dispatchEvent(tabDrag("drop", 990, 400, TAB));
  });
  await settled();

  expect(paneSections()).toHaveLength(2);
  expect(tabIds(pane(0))).toEqual([A]);
  expect(tabIds(pane(1))).toEqual([TAB]);
  expect(threadBody(pane(1))).not.toBeNull();
  expect(messageBoxes(pane(1))).toHaveLength(0);
  expect(stored().threads).toEqual({ [TAB]: T });
  expectNoChatSink(sinks);
});

test("a chat drag that carries the thread's own id places no tab and opens nothing", async () => {
  seed(onePane(A));
  const sinks = await mount();
  const main = document.querySelector("main.conversation") as HTMLElement;
  stubRect(main, 1000, 800);
  stubRoom(1000);

  act(() => {
    main.dispatchEvent(tabDrag("dragover", 500, 400, T));
  });
  await act(async () => {
    main.dispatchEvent(tabDrag("drop", 500, 400, T));
  });
  await settled();

  expect(tabIds()).toEqual([A, TAB]);
  expect(selectedChat()).toBe(A);
  expectNoChatSink(sinks);
});

test("the thread tab's close button removes its entry and the selected chat stays", async () => {
  seed(onePane(A));
  const sinks = await mount();
  await click(tabButton(TAB));

  await click(tabRow(TAB).querySelector(".session-tab-close") as Element);

  expect(tabIds()).toEqual([A]);
  expect(stored().threads).toEqual({});
  expect(selectedChat()).toBe(A);
  expectNoChatSink(sinks);
});

test("a v4 text with a thread tab survives a reload with the tab still there", async () => {
  seed(onePane(TAB));
  const first = await mount();
  expectNoChatSink(first);
  const text = window.sessionStorage.getItem(PANES_STORAGE_KEY);
  cleanup();

  window.sessionStorage.setItem(PANES_STORAGE_KEY, text ?? "");
  const second = await mount();

  expect(tabIds()).toEqual([A, TAB]);
  expect(stored().threads).toEqual({ [TAB]: T });
  expect(focusedGroup(stored()).active).toBe(TAB);
  expect(threadBody()).not.toBeNull();
  expectNoChatSink(second);
});

// P8: App mounts a thread's pane, draws its rows and strip, and wires its menu and sidebar.

/** Two thread tabs, `T` (b1) and `T2` (b2), side by side; the first pane has the focus. */
function twoThreadPanes(): PaneLayout {
  const both = must(openThread(must(openThread(singlePane(), T)), T2));
  return focusGroup(moveTab(both, TAB2, { group: "g1", zone: "right" }), "g1");
}

const tabLabel = (id: string) => tabButton(id).querySelector(".session-tab-label")?.textContent;
const sendButton = (scope: HTMLElement) =>
  within(scope).getByRole("button", { name: t("bots.thread.send") });
const openTabMenu = (id: string) =>
  click(tabRow(id).querySelector('button[aria-label^="Tab actions: "]') as Element);

/** Types `text` in the thread box of `scope` and sends it to the team. */
async function sendToThread(scope: HTMLElement, text: string): Promise<void> {
  fireEvent.change(threadBoxes(scope)[0] as HTMLElement, { target: { value: text } });
  await click(sendButton(scope));
  await settled();
}

test("a thread row in the Bots section opens the thread's tab and shows its pane", async () => {
  const sinks = await mount(threadClients("Plan the launch").props);
  await click(rowByTitle("Plan the launch"));

  expect(tabIds()).toEqual([TAB]);
  expect(tabLabel(TAB)).toBe("# Plan the launch");
  // A thread with no message yet draws its empty-thread line where the log is.
  expect(screen.getByText(t("bots.thread.empty"))).not.toBeNull();
  expect(stored().threads).toEqual({ [TAB]: T });
  expect(focusedGroup(stored()).active).toBe(TAB);
  expect(rowByTitle("Plan the launch").getAttribute("aria-current")).toBe("true");
  expect(selectedChat()).toBeUndefined();
  expectNoChatSink(sinks);
});

test("New shared thread creates a thread with Chief and Verifier and opens its tab", async () => {
  const clients = threadClients("Plan the launch");
  const sinks = await mount(clients.props);
  const trigger = screen.getByRole("button", { name: "Add or manage Bots" });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  await click(screen.getByRole("menuitem", { name: "New shared thread" }));
  await settled();

  const minted = stored().threads[TAB] as string;
  expect(minted).toMatch(/^[0-9a-f-]{36}$/);
  expect(minted).not.toBe(T);
  expect(tabIds()).toEqual([TAB]);
  expect(tabLabel(TAB)).toBe(`# ${t("bots.thread.untitled")}`);
  expect(threadBoxes()).toHaveLength(1);
  const saved = clients.bots.saveGroup.mock.calls.find((call) => call[1] === minted);
  expect(saved?.[3].members.map((member) => member.key)).toEqual(["chief", "verifier"]);
  expectNoChatSink(sinks, { also: [minted] });
});

test("two thread tabs side by side: only the front one loads its history and has a message box", async () => {
  seed(twoThreadPanes());
  const clients = threadClients("First", {
    messages: [savedMessage(1)],
    more: [savedThread(T2, { title: "Second", messages: [savedMessage(2)] })],
  });
  const sinks = await mount(clients.props);
  const reads = () => sinks.calls.filter((call) => call.startsWith("getSubmission "));

  expect(paneSections()).toHaveLength(2);
  expect(reads()).toEqual(['getSubmission ["command-1"]']);
  expect(threadBoxes(pane(0))).toHaveLength(1);
  expect(threadBoxes(pane(1))).toHaveLength(0);
  // The thread behind has not loaded its history: it says so in one line instead of a log that
  // would read as empty.
  expect(within(pane(1)).getByText(t("bots.thread.paneUnloaded"))).not.toBeNull();
  expect(within(pane(1)).queryByRole("list", { name: t("bots.thread.log") })).toBeNull();

  await click(tabButton(TAB2));

  expect(reads()).toEqual(['getSubmission ["command-1"]', 'getSubmission ["command-2"]']);
  expect(threadBoxes(pane(0))).toHaveLength(0);
  expect(threadBoxes(pane(1))).toHaveLength(1);
  expectNoChatSink(sinks, { also: [TAB2, T2] });
});

test("sending from the front thread of two sends for that thread", async () => {
  seed(twoThreadPanes());
  const clients = threadClients("First", { more: [savedThread(T2, { title: "Second" })] });
  const sinks = await mount(clients.props);
  await click(tabButton(TAB2));

  await sendToThread(pane(1), "Ship the resume fix");

  const prompts = [...sinks.durable.commands.values()].map((command) => command.text);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).toContain(`Shared Bot thread ${T2}; message `);
  expect(prompts[0]).not.toContain(T);
  expect(within(pane(1)).getByText("Ship the resume fix")).not.toBeNull();
  expectNoChatSink(sinks, { also: [TAB2, T2], sent: true });
});

test("Rename thread from the tab menu saves the title; the tab and the row read it and the first message keeps it", async () => {
  seed(onePane(TAB));
  const clients = threadClients("");
  const sinks = await mount(clients.props);
  expect(tabLabel(TAB)).toBe(`# ${t("bots.thread.untitled")}`);

  await openTabMenu(TAB);
  await click(screen.getByRole("menuitem", { name: t("bots.thread.renameTab") }));
  const dialog = screen.getByRole("dialog", { name: "Rename thread" });
  fireEvent.change(within(dialog).getByLabelText("Thread name"), {
    target: { value: "Launch plan" },
  });
  await click(within(dialog).getByRole("button", { name: "Save" }));

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(clients.bots.saveGroup).toHaveBeenLastCalledWith(
    FAKE_WORKSPACE_ID,
    T,
    1,
    expect.objectContaining({ title: "Launch plan" }),
  );
  expect(tabLabel(TAB)).toBe("# Launch plan");
  expect(rowByTitle("Launch plan")).not.toBeNull();

  await sendToThread(document.body, "Ship the resume fix");

  expect(sinks.durable.commands.size).toBe(1);
  for (const call of clients.bots.saveGroup.mock.calls) expect(call[3].title).toBe("Launch plan");
  expect(tabLabel(TAB)).toBe("# Launch plan");
  expectNoChatSink(sinks, { sent: true });
});

test("a rename the server refuses shows the dialog's failure line and keeps the old title", async () => {
  seed(onePane(TAB));
  const clients = threadClients("Plan the launch");
  const sinks = await mount(clients.props);
  clients.bots.saveGroup.mockRejectedValueOnce(new Error("refused"));

  await openTabMenu(TAB);
  await click(screen.getByRole("menuitem", { name: t("bots.thread.renameTab") }));
  const dialog = screen.getByRole("dialog", { name: "Rename thread" });
  fireEvent.change(within(dialog).getByLabelText("Thread name"), { target: { value: "Other" } });
  await click(within(dialog).getByRole("button", { name: "Save" }));

  expect(within(dialog).getByRole("alert").textContent).toContain(t("bots.thread.renameFailed"));
  expect(tabLabel(TAB)).toBe("# Plan the launch");
  expectNoChatSink(sinks);
});

test("Remove thread… asks, removes the thread and closes its tab", async () => {
  seed(onePane(TAB));
  const clients = threadClients("Plan the launch");
  const sinks = await mount(clients.props);

  await openTabMenu(TAB);
  await click(screen.getByRole("menuitem", { name: t("bots.thread.removeTab") }));
  const ask = screen.getByRole("alertdialog", {
    name: tf("bots.thread.removeTitle", { title: "Plan the launch" }),
  });
  expect(ask.textContent).toContain(t("bots.thread.removeHelp"));
  expect(clients.bots.removeGroup).not.toHaveBeenCalled();
  expect(tabIds()).toEqual([A, TAB]);

  await click(within(ask).getByRole("button", { name: t("bots.thread.remove") }));

  expect(clients.bots.removeGroup).toHaveBeenCalledExactlyOnceWith(FAKE_WORKSPACE_ID, T, 1);
  // Only the saved group goes: the Bots and their chats stay.
  expect(clients.bots.remove).not.toHaveBeenCalled();
  expect(clients.bots.chat).not.toHaveBeenCalled();
  expect(tabIds()).toEqual([A]);
  expect(stored().threads).toEqual({});
  expect(screen.queryByRole("button", { name: /# Plan the launch/ })).toBeNull();
  expectNoChatSink(sinks);
});

test("Remove thread… on Cancel removes nothing", async () => {
  seed(onePane(TAB));
  const clients = threadClients("Plan the launch");
  const sinks = await mount(clients.props);

  await openTabMenu(TAB);
  await click(screen.getByRole("menuitem", { name: t("bots.thread.removeTab") }));
  await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }));

  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(clients.bots.removeGroup).not.toHaveBeenCalled();
  expect(tabIds()).toEqual([A, TAB]);
  expectNoChatSink(sinks);
});

test("the tab menu of a thread in the vault lists Rename thread and Remove thread… after the pane items", async () => {
  seed(twoPanes());
  const sinks = await mount(threadClients("Plan the launch").props);

  await openTabMenu(TAB);

  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Split right",
    "Split down",
    "Move to pane 2",
    "Close pane",
    t("bots.thread.renameTab"),
    t("bots.thread.removeTab"),
  ]);
  expectNoChatSink(sinks);
});

test("after a reload the tab comes back from the stored layout, with its thread paused", async () => {
  seed(onePane(TAB));
  const first = await mount(threadClients("Plan the launch").props);
  expect(threadBody()?.textContent).toContain(t("bots.thread.restored"));
  expectNoChatSink(first);
  const text = window.sessionStorage.getItem(PANES_STORAGE_KEY);
  cleanup();

  window.sessionStorage.setItem(PANES_STORAGE_KEY, text ?? "");
  const second = await mount(threadClients("Plan the launch").props);

  expect(tabIds()).toEqual([A, TAB]);
  expect(tabLabel(TAB)).toBe("# Plan the launch");
  expect(threadBody()?.textContent).toContain(t("bots.thread.restored"));
  expect(threadBoxes()).toHaveLength(1);
  expectNoChatSink(second);
});

test("after a restart the tab comes back from the layout.panes setting, with its thread paused", async () => {
  const sinks = await mount(
    threadClients("Plan the launch", { panes: serializeLayout(onePane(TAB)) }).props,
  );

  expect(tabIds()).toEqual([A, TAB]);
  expect(tabLabel(TAB)).toBe("# Plan the launch");
  expect(threadBody()?.textContent).toContain(t("bots.thread.restored"));
  expect(selectedChat()).toBeUndefined();
  expectNoChatSink(sinks);
});

test("a thread that is no longer in the vault says so, and its Close tab button closes the tab", async () => {
  seed(onePane(TAB));
  const sinks = await mount(threadClients("", { none: true }).props);

  expect(screen.getByText(t("bots.thread.paneMissing"))).not.toBeNull();
  expect(threadBoxes()).toHaveLength(0);
  // Rename and Remove need a thread to act on.
  await openTabMenu(TAB);
  expect(screen.queryByRole("menuitem", { name: t("bots.thread.renameTab") })).toBeNull();
  fireEvent.keyDown(document.body, { key: "Escape" });

  await click(screen.getByRole("button", { name: t("bots.thread.closeTab") }));

  expect(tabIds()).toEqual([A]);
  expect(stored().threads).toEqual({});
  expectNoChatSink(sinks);
});

test("with a thread in front, Home shows its participants and Connectors and Files their thread lines; a chat tab brings the chat's back", async () => {
  seed(onePane(TAB));
  const inventory = { get: vi.fn().mockResolvedValue({ mcp_servers: [], reasons: {} }) };
  const sinks = await mount({
    ...threadClients("Plan the launch").props,
    inventoryApi: inventory as unknown as InventoryApi,
  });

  expect(screen.getByText("Participants")).not.toBeNull();
  expect((screen.getByLabelText("Include Planner") as HTMLInputElement).checked).toBe(true);
  await click(railTab("Connectors"));
  expect(screen.getByText(/^A shared thread has no connectors of its own/)).not.toBeNull();
  expect(inventory.get).not.toHaveBeenCalled();
  await click(railTab("Files"));
  expect(screen.getByText(/^A shared thread lists no files/)).not.toBeNull();

  await click(tabButton(A));
  expect(screen.queryByText(/^A shared thread lists no files/)).toBeNull();
  // The chat's Files tab is its Explorer (it replaced the tab's own empty line).
  expect(screen.getByRole("region", { name: "Explorer" })).not.toBeNull();
  await click(railTab("Connectors"));
  expect(screen.queryByText(/^A shared thread has no connectors of its own/)).toBeNull();
  expect(inventory.get).toHaveBeenCalledWith(A, expect.any(AbortSignal));
  await click(railTab("Home"));
  expect(screen.queryByText("Participants")).toBeNull();
  expectNoChatSink(sinks);
});

test("a participant's Open Bot chat opens that Bot's chat as a tab and the sidebar turns to it", async () => {
  seed(onePane(TAB));
  const sinks = await mount(threadClients("Plan the launch").props);

  // Every Bot that can join has a row; only the member with a chat of its own can be opened.
  const planner = within(screen.getByRole("listitem", { name: "Planner" }));
  await click(planner.getByRole("button", { name: "Open Planner chat" }));

  expect(tabIds()).toEqual([A, TAB, B]);
  // A Bot's own chat has no row in the session list, so the selection reads off the tab and store.
  expect(tabButton(B).getAttribute("aria-selected")).toBe("true");
  expect(window.sessionStorage.getItem("viki.selected")).toBe(B);
  expect(focusedGroup(stored()).active).toBe(B);
  expect(screen.queryByText("Participants")).toBeNull();
  expectNoChatSink(sinks);
});

test("the tab has the threads icon and, while the thread runs, the working mark that its row shows too", async () => {
  seed(onePane(TAB));
  const sinks = await mount(threadClients("Plan the launch").props);

  expect(tabRow(TAB).querySelector('svg[data-icon="threads"]')).not.toBeNull();
  expect(tabMark(TAB)).toBeNull();
  expect(rowByTitle("Plan the launch").querySelector(".state-mark")).toBeNull();

  await sendToThread(document.body, "Ship the resume fix");

  expect(tabMark(TAB)).toBe("working");
  expect(
    rowByTitle("Plan the launch").querySelector(".state-mark")?.getAttribute("data-state"),
  ).toBe("working");
  expectNoChatSink(sinks, { sent: true });
});

test("the thread in front is shown to the store only while the chat is on screen", async () => {
  seed(onePane(TAB));
  const clients = threadClients("Plan the launch", { messages: [savedMessage(1)] });
  // The history read never answers, so leaving the chat must cancel it, and coming back must start
  // it again: the second read is what tells that the store was shown nothing meanwhile.
  const sinks = await mount(clients.props, (durable) => {
    durable.getSubmission = () => new Promise(() => {});
  });
  const reads = () => sinks.calls.filter((call) => call.startsWith("getSubmission ")).length;
  const rail = () => within(screen.getByRole("navigation", { name: "Navigation and sessions" }));
  expect(reads()).toBe(1);

  await click(rail().getByRole("button", { name: /^Kanban/ }));
  await click(rail().getByRole("button", { name: "Chat" }));

  expect(reads()).toBe(2);
  expectNoChatSink(sinks);
});

// F1: the front thread's rule, the guards one by one, and the removal and rename words.

const group = (id: string, tabs: string[], active: string | null): PaneGroup => ({
  kind: "group",
  id,
  tabs,
  active,
});
/** A layout whose focus is `focused` and whose focused chat pane is `focusedChat`; only these two
 * fields are read by the front rule, which takes the groups on screen separately. */
const focus = (focused: string, focusedChat: string | null = focused): PaneLayout => ({
  ...singlePane(),
  focused,
  focusedChat,
});

test("the front thread rule: step 1, the thread tab active in the focused pane, beats the one before", () => {
  const drawn = [group("g1", ["b1"], "b1"), group("g2", ["b2"], "b2")];
  expect(frontThreadTabOf(focus("g2"), drawn, "b1")).toBe("b2");
});

test("the front thread rule: step 1 reads the focused chat pane while a file pane has the focus", () => {
  const drawn = [group("g1", ["b1"], "b1"), group("g2", ["b2"], "b2"), group("g3", ["f1"], "f1")];
  expect(focusedThreadTabOf(focus("g3", "g2"), drawn)).toBe("b2");
  expect(frontThreadTabOf(focus("g3", "g2"), drawn, "b1")).toBe("b2");
});

test("the front thread rule: a focused pane that is not on screen gives no step 1", () => {
  expect(focusedThreadTabOf(focus("g2"), [group("g1", ["b1"], "b1")])).toBeNull();
});

test("the front thread rule: step 2, the thread that was in front stays while its tab is still active on screen", () => {
  const drawn = [group("g1", ["b1"], "b1"), group("g2", ["b2"], "b2"), group("g3", [A], A)];
  expect(frontThreadTabOf(focus("g3"), drawn, "b2")).toBe("b2");
});

test("the front thread rule: step 2 ends when that tab is no longer active in a drawn group", () => {
  const drawn = [group("g1", ["b1"], "b1"), group("g3", [A], A)];
  expect(frontThreadTabOf(focus("g3"), drawn, "b2")).toBe("b1");
  // Behind another tab of its pane it is not on screen either.
  expect(
    frontThreadTabOf(focus("g3"), [group("g1", ["b2", "b1"], "b1"), group("g3", [A], A)], "b2"),
  ).toBe("b1");
});

test("the front thread rule: step 3, with no thread focused and none before, the first drawn group with a thread tab", () => {
  const drawn = [group("g1", [A], A), group("g2", ["b2"], "b2"), group("g3", ["b1"], "b1")];
  expect(frontThreadTabOf(focus("g1"), drawn, null)).toBe("b2");
});

test("the front thread rule: none when no drawn group shows a thread tab", () => {
  expect(frontThreadTabOf(focus("g1"), [group("g1", [A, "b1"], A)], null)).toBeNull();
  expect(frontThreadTabOf(focus("g1"), [], "b1")).toBeNull();
});

/** Two thread panes and a chat pane to their right, the first thread pane focused. */
function threadsBesideChat(): PaneLayout {
  const withChat = moveTab(openTab(twoThreadPanes(), B), B, { group: "g2", zone: "right" });
  return focusGroup(withChat, "g1");
}

const chatGroupOf = (l: PaneLayout, id: string): string =>
  (paneGroups(l).find((one) => one.tabs.includes(id)) as PaneGroup).id;
const reads = (sinks: Sinks) => sinks.calls.filter((call) => call.startsWith("getSubmission "));
const twoThreadClients = () =>
  threadClients("First", {
    messages: [savedMessage(1)],
    more: [savedThread(T2, { title: "Second", messages: [savedMessage(2)] })],
  });

test("a restored layout with two thread panes and the chat pane focused loads the first thread without a click", async () => {
  const layout = threadsBesideChat();
  seed(focusGroup(layout, chatGroupOf(layout, B)));
  const sinks = await mount(twoThreadClients().props);

  expect(paneSections()).toHaveLength(3);
  expect(reads(sinks)).toEqual(['getSubmission ["command-1"]']);
  expect(threadBoxes(pane(0))).toHaveLength(1);
  expect(threadBoxes(pane(1))).toHaveLength(0);
  expect(within(pane(1)).getByText(t("bots.thread.paneUnloaded"))).not.toBeNull();
  expect(tabButton(B).getAttribute("aria-selected")).toBe("true");
  expectNoChatSink(sinks, { also: [TAB2, T2] });
});

test("focus moving from a thread pane to a chat pane leaves that thread its message box, and the rail row loses aria-current", async () => {
  seed(threadsBesideChat());
  const sinks = await mount(twoThreadClients().props);
  await click(tabButton(TAB2));
  expect(threadBoxes(pane(1))).toHaveLength(1);
  expect(rowByTitle("Second").getAttribute("aria-current")).toBe("true");
  expect(rowByTitle("First").getAttribute("aria-current")).toBeNull();
  const before = reads(sinks);

  await act(async () => {
    fireEvent.pointerDown(pane(2));
  });
  await settled();

  expect(pane(2).hasAttribute("data-focused")).toBe(true);
  expect(threadBoxes(pane(0))).toHaveLength(0);
  expect(threadBoxes(pane(1))).toHaveLength(1);
  expect(reads(sinks)).toEqual(before);
  // The thread keeps its box, but the sidebar and the row follow the focused pane: a chat.
  expect(rowByTitle("Second").getAttribute("aria-current")).toBeNull();
  expectNoChatSink(sinks, { also: [TAB2, T2] });
});

test("the row in front loses aria-current while another view is on screen", async () => {
  seed(onePane(TAB));
  const sinks = await mount(threadClients("Plan the launch").props);
  expect(rowByTitle("Plan the launch").getAttribute("aria-current")).toBe("true");

  await click(
    within(screen.getByRole("navigation", { name: "Navigation and sessions" })).getByRole(
      "button",
      {
        name: "Kanban",
      },
    ),
  );

  expect(rowByTitle("Plan the launch").getAttribute("aria-current")).toBeNull();
  expectNoChatSink(sinks);
});

test("closing the front thread's tab beside a second thread pane hands the box and the history to the second", async () => {
  seed(twoThreadPanes());
  const sinks = await mount(twoThreadClients().props);
  expect(reads(sinks)).toEqual(['getSubmission ["command-1"]']);
  expect(threadBoxes()).toHaveLength(1);

  await click(tabRow(TAB).querySelector(".session-tab-close") as Element);

  expect(tabIds()).toEqual([TAB2]);
  expect(reads(sinks)).toEqual(['getSubmission ["command-1"]', 'getSubmission ["command-2"]']);
  expect(threadBoxes()).toHaveLength(1);
  expect(tabLabel(TAB2)).toBe("# Second");
  expect(stored().threads).toEqual({ [TAB2]: T2 });
  expectNoChatSink(sinks, { also: [TAB2, T2] });
});

test("removing the front thread among several panes closes its tab and the next thread takes the box", async () => {
  seed(twoThreadPanes());
  const clients = twoThreadClients();
  const sinks = await mount(clients.props);

  await openTabMenu(TAB);
  await click(screen.getByRole("menuitem", { name: t("bots.thread.removeTab") }));
  await click(
    within(screen.getByRole("alertdialog")).getByRole("button", { name: t("bots.thread.remove") }),
  );

  expect(clients.bots.removeGroup).toHaveBeenCalledExactlyOnceWith(FAKE_WORKSPACE_ID, T, 1);
  expect(tabIds()).toEqual([TAB2]);
  expect(threadBoxes()).toHaveLength(1);
  expect(reads(sinks)).toContain('getSubmission ["command-2"]');
  expect(stored().threads).toEqual({ [TAB2]: T2 });
  expectNoChatSink(sinks, { also: [TAB2, T2] });
});

test("a view change away and back with two thread panes keeps the box with the focused one", async () => {
  seed(twoThreadPanes());
  const sinks = await mount(twoThreadClients().props);
  await click(tabButton(TAB2));
  const rail = () => within(screen.getByRole("navigation", { name: "Navigation and sessions" }));

  await click(rail().getByRole("button", { name: /^Kanban/ }));
  await click(rail().getByRole("button", { name: "Chat" }));

  expect(threadBoxes(pane(0))).toHaveLength(0);
  expect(threadBoxes(pane(1))).toHaveLength(1);
  expectNoChatSink(sinks, { also: [TAB2, T2] });
});

test("with one pane on screen only its thread loads and has a box", async () => {
  viewport = 1000;
  seed(twoThreadPanes());
  const sinks = await mount(twoThreadClients().props);

  expect(paneSections()).toHaveLength(0);
  expect(tabIds()).toEqual([TAB, TAB2]);
  expect(reads(sinks)).toEqual(['getSubmission ["command-1"]']);
  expect(threadBoxes()).toHaveLength(1);
  expectNoChatSink(sinks, { also: [TAB2, T2] });
});

test("with one pane on screen a thread in a pane that is not shown loads nothing", async () => {
  viewport = 1000;
  seed(twoPanes());
  const sinks = await mount(
    threadClients("Plan the launch", { messages: [savedMessage(1)] }).props,
  );

  expect(paneSections()).toHaveLength(0);
  expect(reads(sinks)).toEqual([]);
  expect(threadBoxes()).toHaveLength(0);
  expectNoChatSink(sinks);
});

test("while the window does not know its vault yet the pane reads loading, not that the thread is missing", async () => {
  seed(onePane(TAB));
  const clients = threadClients("Plan the launch");
  // The workspace listing never answers, so the window cannot tell which vault it is in.
  const shell = clients.props.shell;
  if (!shell) throw new Error("the fixture has a shell");
  shell.workspaces = () => new Promise(() => {});
  const sinks = await mount(clients.props);

  expect(threadBody()?.textContent).toContain(t("bots.thread.paneLoading"));
  expect(screen.queryByText(t("bots.thread.paneMissing"))).toBeNull();
  expectNoChatSink(sinks);
});

// F4: the history of the front thread waits for the connection.

test("a restored thread tab in front reads its history only once the connection is open", async () => {
  seed(onePane(TAB));
  const sinks = await mount(
    threadClients("Plan the launch", { messages: [savedMessage(1)] }).props,
    undefined,
    [],
    false,
  );

  // The saved threads are loaded and the tab is in front, but the socket has not opened.
  expect(tabLabel(TAB)).toBe("# Plan the launch");
  expect(reads(sinks)).toEqual([]);
  expect(threadBoxes()).toHaveLength(1);
  expectNoChatSink(sinks);

  act(() => sinks.socket.open());
  await settled();

  expect(reads(sinks)).toEqual(['getSubmission ["command-1"]']);
  expect(threadBoxes()).toHaveLength(1);
  expectNoChatSink(sinks);
});

test("a connection that drops and returns does not read a thread whose history is loaded again", async () => {
  seed(onePane(TAB));
  const sinks = await mount(
    threadClients("Plan the launch", { messages: [savedMessage(1)] }).props,
    (durable) => {
      // The source the message points at, so the first read ends with the history loaded.
      durable.commands.set("command-1", {
        command_id: "command-1",
        session_id: B,
        generation: GENERATION,
        draft_revision: 1,
        state: "accepted",
        reason: "",
        created_at: STAMP,
        updated_at: STAMP,
        bytes: 1,
        text: `Shared Bot thread ${T}; message message-1. You are Planner.\nVIKI_THREAD_CONTEXT ${JSON.stringify({ request: "Plan it", handoff: null })}`,
      });
    },
  );
  expect(reads(sinks)).toEqual(['getSubmission ["command-1"]']);
  expect(screen.queryByText(t("bots.thread.sourceError"))).toBeNull();

  // The client retries after a timer: take that timer so the case never sleeps.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    act(() => sinks.socket.onclose?.({ code: 1006 }));
    await settled();
    act(() => vi.advanceTimersByTime(10_000));
  } finally {
    vi.useRealTimers();
  }
  act(() => sinks.socket.open());
  await settled();

  expect(reads(sinks)).toEqual(['getSubmission ["command-1"]']);
  expect(screen.queryByText(t("bots.thread.sourceError"))).toBeNull();
  expect(threadBoxes()).toHaveLength(1);
  expectNoChatSink(sinks);
});

// Each guard on its own. The layout holds the thread twice: as its tab `b1` and, in the strip, as
// a chat-shaped tab with the thread's own id, which is what a hand-edited or damaged layout could
// carry. Every sink the id could reach is then asked by a click, a menu item or a drop.

/** A pane holding Alpha, the thread's id as a plain tab and the thread's own tab; Alpha in front. */
function threadIdAsChatTab(): PaneLayout {
  const withTab = openTab(openTab(singlePane(), T), A);
  return openTab(must(openThread(withTab, T)), A);
}

test("guard openSession: choosing a chat-shaped tab with the thread's id opens no chat", async () => {
  seed(threadIdAsChatTab());
  const sinks = await mount(threadClients("Plan the launch").props, undefined, [T]);

  await click(tabButton(T));

  expect(selectedChat()).toBe(A);
  expectNoChatSink(sinks);
});

test("guard select: choosing a held chat-shaped tab with the thread's id selects nothing", async () => {
  seed(threadIdAsChatTab());
  const sinks = await mount(threadClients("Plan the launch").props, undefined, [T]);
  await holdChat(sinks, T);

  await click(tabButton(T));

  expect(selectedChat()).toBe(A);
  expectNoChatSink(sinks);
});

test("guard openSessionWindow: New window on a chat-shaped tab with the thread's id asks no window", async () => {
  seed(threadIdAsChatTab());
  const sinks = await mount(threadClients("Plan the launch").props, undefined, [T]);

  await click(tabRow(T).querySelector('button[aria-label^="Tab actions: "]') as Element);
  await click(screen.getByRole("menuitem", { name: "New window" }));

  expectNoChatSink(sinks);
});

/** The thread's layout, restored with the thread's id as a chat tab active in a pane: `focused`
 * says whether that pane has the focus (the other pane holds Beta). */
function restoredThreadIdPane(focused: boolean): PaneLayout {
  const split = moveTab(openTab(singlePane(), T), B, { group: "g1", zone: "right" });
  const shows = openTab(must(openThread(focusGroup(split, "g1"), T)), T);
  return focusGroup(shows, focused ? "g1" : "g2");
}

test("guard of the restore's quiet open: a restored pane showing a chat-shaped tab with the thread's id opens no chat", async () => {
  seed(restoredThreadIdPane(false));
  const sinks = await mount(threadClients("Plan the launch").props, undefined, [T]);

  expect(tabButton(B).getAttribute("aria-selected")).toBe("true");
  expectNoChatSink(sinks);
});

test("guard of the restore's selection: the focused restored pane showing the thread's id selects no chat", async () => {
  seed(restoredThreadIdPane(true));
  const sinks = await mount(threadClients("Plan the launch").props, undefined, [T]);

  expect(selectedChat()).toBeUndefined();
  expectNoChatSink(sinks);
});

// The thread exists only in the store here (no tab, no `threads` entry): only the store clause of
// `chatSinkAllowed` knows it, and the id arrives as a drag.

test("the thread's id dragged onto a pane when only the store knows it places no tab and opens nothing", async () => {
  seed(openTab(singlePane(), A), { noThread: true });
  const sinks = await mount(threadClients("Plan the launch").props);
  const main = document.querySelector("main.conversation") as HTMLElement;
  stubRect(main, 1000, 800);
  stubRoom(1000);

  act(() => {
    main.dispatchEvent(tabDrag("dragover", 500, 400, T));
  });
  await act(async () => {
    main.dispatchEvent(tabDrag("drop", 500, 400, T));
  });
  await settled();

  expect(tabIds()).toEqual([A]);
  expect(selectedChat()).toBe(A);
  expectNoChatSink(sinks);
});

test("the thread's id dropped on a tab strip when only the store knows it places no tab and opens nothing", async () => {
  seed(openTab(singlePane(), A), { noThread: true });
  const sinks = await mount(threadClients("Plan the launch").props);

  await act(async () => {
    fireEvent.drop(tabRow(A), {
      dataTransfer: { getData: (kind: string) => (kind === CHAT_DRAG_TYPE ? T : "") },
    });
  });
  await settled();

  expect(tabIds()).toEqual([A]);
  expect(selectedChat()).toBe(A);
  expectNoChatSink(sinks);
});

// Remove thread… and Rename thread.

test("Remove thread… is off while the thread runs and a line under it gives the reason", async () => {
  seed(onePane(TAB));
  const clients = threadClients("Plan the launch");
  const sinks = await mount(clients.props);
  await sendToThread(document.body, "Ship the resume fix");

  await openTabMenu(TAB);

  // The name is the label alone; the reason is the item's description.
  const item = screen.getByRole("menuitem", {
    name: t("bots.thread.removeTab"),
    description: t("bots.thread.removeBlocked"),
  });
  expect(item.getAttribute("aria-disabled")).toBe("true");
  await click(item);
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(clients.bots.removeGroup).not.toHaveBeenCalled();
  expectNoChatSink(sinks, { sent: true });
});

test("a run that starts after the removal's confirmation opened keeps the dialog and says why", async () => {
  seed(onePane(TAB));
  const clients = threadClients("Plan the launch");
  const sinks = await mount(clients.props);
  await openTabMenu(TAB);
  await click(screen.getByRole("menuitem", { name: t("bots.thread.removeTab") }));
  await sendToThread(document.body, "Ship the resume fix");

  const ask = screen.getByRole("alertdialog");
  await click(within(ask).getByRole("button", { name: t("bots.thread.remove") }));

  expect(screen.getByRole("alertdialog")).toBe(ask);
  expect(within(ask).getByRole("alert").textContent).toBe(t("bots.thread.removeBlocked"));
  expect(clients.bots.removeGroup).not.toHaveBeenCalled();
  expect(tabIds()).toEqual([A, TAB]);
  expectNoChatSink(sinks, { sent: true });
});

test("a removal the server refuses keeps the dialog and the tab and says the save failed", async () => {
  seed(onePane(TAB));
  const clients = threadClients("Plan the launch");
  const sinks = await mount(clients.props);
  clients.bots.removeGroup.mockRejectedValueOnce(new Error("refused"));
  await openTabMenu(TAB);
  await click(screen.getByRole("menuitem", { name: t("bots.thread.removeTab") }));

  const ask = screen.getByRole("alertdialog");
  await click(within(ask).getByRole("button", { name: t("bots.thread.remove") }));

  expect(screen.getByRole("alertdialog")).toBe(ask);
  expect(within(ask).getByRole("alert").textContent).toBe(t("bots.thread.saveError"));
  expect(tabIds()).toEqual([A, TAB]);
  expectNoChatSink(sinks);
});

test("after a removal the app announces it in the rail's status line", async () => {
  seed(onePane(TAB));
  const sinks = await mount(threadClients("Plan the launch").props);

  await openTabMenu(TAB);
  await click(screen.getByRole("menuitem", { name: t("bots.thread.removeTab") }));
  await click(
    within(screen.getByRole("alertdialog")).getByRole("button", { name: t("bots.thread.remove") }),
  );

  const note = screen.getByText(tf("bots.thread.removed", { title: "Plan the launch" }));
  expect(note.getAttribute("role")).toBe("status");
  expectNoChatSink(sinks);
});

test("Rename thread cannot save an empty name", async () => {
  seed(onePane(TAB));
  const clients = threadClients("Plan the launch");
  const sinks = await mount(clients.props);
  await openTabMenu(TAB);
  await click(screen.getByRole("menuitem", { name: t("bots.thread.renameTab") }));
  const dialog = screen.getByRole("dialog", { name: "Rename thread" });
  const field = within(dialog).getByLabelText("Thread name");

  fireEvent.change(field, { target: { value: "   " } });
  const save = within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(save.disabled).toBe(true);
  await act(async () => {
    fireEvent.keyDown(field, { key: "Enter" });
  });
  await settled();

  expect(clients.bots.saveGroup).not.toHaveBeenCalled();
  expect(screen.getByRole("dialog", { name: "Rename thread" })).toBe(dialog);
  expect(tabLabel(TAB)).toBe("# Plan the launch");
  expectNoChatSink(sinks);
});

test("in the participants block a member shows its state and a Bot that is not a member shows none", async () => {
  seed(onePane(TAB));
  const sinks = await mount(threadClients("Plan the launch", { extraBot: true }).props);

  const planner = within(screen.getByRole("listitem", { name: "Planner" }));
  const reviewer = within(screen.getByRole("listitem", { name: "Reviewer" }));
  expect(planner.getByRole("checkbox", { name: "Include Planner" })).toHaveProperty(
    "checked",
    true,
  );
  expect(document.querySelector('[aria-label="Planner"] .state-mark')).not.toBeNull();
  expect(reviewer.getByRole("checkbox", { name: "Include Reviewer" })).toHaveProperty(
    "checked",
    false,
  );
  expect(document.querySelector('[aria-label="Reviewer"] .state-mark')).toBeNull();
  expectNoChatSink(sinks);
});

test("a member bound to a Bot the sidebar's list did not hold is named once the list is read again", async () => {
  seed(onePane(TAB));
  const clients = threadClients("Plan the launch");
  // The store's read (first) holds the Bot, so its member is restored enabled; the sidebar's read
  // (second) comes back without it, as when the relay makes the Bot after the sidebar read. Every
  // read after that holds the Bot: the one the window asks for once it sees a member bound to a Bot
  // the sidebar's list lacks is what names the member.
  const withBot = await clients.bots.list();
  clients.bots.list.mockClear();
  clients.bots.list.mockResolvedValueOnce(withBot).mockResolvedValueOnce({ ...withBot, bots: [] });
  const sinks = await mount(clients.props);
  await settled();

  expect(screen.queryByText("Unavailable Bot")).toBeNull();
  const box = screen.getByRole("checkbox", { name: "Include Planner" }) as HTMLInputElement;
  expect(box.checked).toBe(true);
  expectNoChatSink(sinks);
});

test("a Bot that no list holds is asked for once", async () => {
  // The same moves in a window whose list holds the member's Bot (`held`) and in one whose list
  // never does: what the second makes beyond the first is what the bound member costs.
  async function readsAfterMoves(held: boolean): Promise<{ first: number; last: number }> {
    seed(onePane(TAB));
    const clients = threadClients("Plan the launch");
    const withBot = await clients.bots.list();
    clients.bots.list.mockClear();
    // A fresh array on every read, as a server answers: the effect sees a new list each time.
    if (!held) clients.bots.list.mockImplementation(async () => ({ ...withBot, bots: [] }));
    const sinks = await mount(clients.props);
    const first = clients.bots.list.mock.calls.length;
    await settled();
    await settled();
    await click(tabButton(TAB));
    await click(tabButton(A));
    await click(tabButton(TAB));
    await settled();
    expectNoChatSink(sinks);
    const last = clients.bots.list.mock.calls.length;
    cleanup();
    return { first, last };
  }

  const held = await readsAfterMoves(true);
  const missing = await readsAfterMoves(false);

  // Numbers observed. Held list: the store's read and the sidebar's read (2 at the first settle),
  // and the tab moves add one (3). List without the Bot, code without the rule: 3 and 4, because
  // the store reads once more for a member it could not match; the sidebar still read once. With
  // the rule: 4 and 5, exactly one more than that, the sidebar's second read, and the same one
  // read from the tab moves. The remembered id stops every later effect run and re-render from
  // asking again, so the count stays at 5 however often the window renders.
  expect({ held, missing }).toEqual({
    held: { first: 2, last: 3 },
    missing: { first: 4, last: 5 },
  });
});

test("the sink check reads a draft save or a submit by the chat it is keyed to", () => {
  expect(chatKeyOf(`saveDraft ${JSON.stringify([B, 3, `Shared Bot thread ${T}; hello`])}`)).toBe(B);
  expect(chatKeyOf(`saveDraft ${JSON.stringify([T, 3, "x"])}`)).toBe(T);
  expect(chatKeyOf(`submitCommand ${JSON.stringify([{ command_id: "c", session_id: TAB }])}`)).toBe(
    TAB,
  );
  expect(chatKeyOf(`getDraft ${JSON.stringify([T])}`)).toBeNull();
});
