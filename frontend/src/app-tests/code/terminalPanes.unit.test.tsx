/**
 * Terminal tabs as App draws them: their strip rows (the icon lead, the state mark, no pin), the
 * pane body that shows a terminal with no message box, the tab menu, the ended terminal's Start
 * again and Close, a tab dragged into a new pane, the one-pane strip and the keys. Through all of
 * it the selected chat stays put, read off the rail's selected row. `TerminalScreens` is a fake
 * that logs what the pane does with a screen; `useTerminalNotices` is stubbed (its own suite
 * covers it). The routing behind these controls is pinned by terminalTabs.unit.test.tsx.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { FakeSocket, fakeRest, sessionRow } from "../../accept/m3b/fakes";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import { CHAT_DRAG_TYPE } from "../../components/Panes/paneDrop";
import { parseLayout, serializeLayout } from "../../state/paneFormat";
import {
  focusGroup,
  moveTab,
  openTab,
  openTerminal,
  type PaneLayout,
  singlePane,
} from "../../state/panes";
import type { TerminalRow } from "../../state/terminalProtocol";
import type { TerminalStreams } from "../../state/terminalStreams";
import type { StartTerminalResult, Terminals, TerminalsSnapshot } from "../../state/terminals";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import { createViki } from "../../state/viki";
import { fakeDurable } from "../../testDurable";

const screenLog: string[] = [];

vi.mock("../../components/Terminals/TerminalScreens", () => ({
  TerminalScreens: class {
    mount(id: string): void {
      screenLog.push(`mount ${id}`);
    }
    unmount(id: string): void {
      screenLog.push(`unmount ${id}`);
    }
    focus(id: string): void {
      screenLog.push(`focus ${id}`);
    }
    claim(): void {}
    dispose(id: string): void {
      screenLog.push(`dispose ${id}`);
    }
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
  window.sessionStorage.clear();
  window.localStorage.clear();
  screenLog.length = 0;
  // Wide enough to dock both rails, so panes sit side by side and a new one may open.
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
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

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const C = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const CODE_ID = "55555555-5555-4555-8555-555555555555";
const WORKTREE_ID = "66666666-6666-4666-8666-666666666666";
const X = "11111111-1111-4111-8111-111111111111";
const Y = "22222222-2222-4222-8222-222222222222";

function row(id: string, overrides: Partial<TerminalRow> = {}): TerminalRow {
  return {
    terminal_id: id,
    workspace_id: CODE_ID,
    worktree_id: null,
    agent: "shell",
    label: "Shell",
    title: "PowerShell",
    activity: null,
    failed: false,
    exit_code: null,
    ended: false,
    created_at: "2026-01-01T00:00:00Z",
    cols: 80,
    rows: 24,
    ...overrides,
  };
}

/** A client whose list arrives only when the test sends one, and which records its calls. */
function fakeTerminals() {
  let snapshot: TerminalsSnapshot = { ready: false, supported: true, windowsBuild: null, rows: [] };
  const listeners = new Set<() => void>();
  const calls: string[] = [];
  let reply: StartTerminalResult = { code: "unavailable" };
  const terminals: Terminals = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    agents: async () => null,
    async start(args) {
      calls.push(`start ${args.workspaceId} ${args.worktreeId} ${args.agent}`);
      return reply;
    },
    close(terminalId) {
      calls.push(`close ${terminalId}`);
      return true;
    },
  };
  async function list(rows: readonly TerminalRow[]): Promise<void> {
    act(() => {
      snapshot = { ...snapshot, ready: true, rows };
      for (const listener of [...listeners]) listener();
    });
    await settled();
  }
  return {
    terminals,
    list,
    calls,
    startReply: (next: StartTerminalResult) => {
      reply = next;
    },
  };
}

const streams: TerminalStreams = {
  attach: () => () => {},
  input: () => {},
  resize: () => {},
  claim: () => {},
};

function organization(): SessionMetadataApi {
  return {
    list: async () => [],
    patch: async () => {
      throw new Error("unused");
    },
    remove: async () => true,
  };
}

/** Mounts App on the layout in `viki.panes`; without `terminals` the window has no client. */
async function mount(terminals?: Terminals): Promise<FakeSocket> {
  const socket = new FakeSocket(true);
  const viki = createViki({
    url: "ws://127.0.0.1:8765/ws",
    token: "tok",
    createSocket: () => socket,
  });
  viki.client.connect();
  render(
    <App
      viki={viki}
      rest={fakeRest({
        sessions: [
          sessionRow({ session_id: A, title: "Alpha" }),
          sessionRow({ session_id: B, title: "Beta" }),
          sessionRow({ session_id: C, title: "Gamma" }),
        ],
      })}
      durable={fakeDurable()}
      organization={organization()}
      {...(terminals ? { terminals, terminalStreams: streams } : {})}
    />,
  );
  act(() => socket.open());
  await settled();
  return socket;
}

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

function must(l: PaneLayout | null): PaneLayout {
  if (!l) throw new Error("no room for the terminal tab");
  return l;
}

/** One pane: Alpha's tab, then X's terminal tab, with Alpha active (the restore selects it). */
function onePane(): PaneLayout {
  return openTab(must(openTerminal(openTab(singlePane(), A), X)), A);
}

function twoPanes(): PaneLayout {
  const split = moveTab(openTab(singlePane(), A), B, { group: "g1", zone: "right" });
  return focusGroup(must(openTerminal(focusGroup(split, "g1"), X)), "g2");
}

function seed(l: PaneLayout): void {
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(l));
}

function stored(): PaneLayout {
  const l = parseLayout(window.sessionStorage.getItem(PANES_STORAGE_KEY));
  if (!l) throw new Error("no layout in viki.panes");
  return l;
}

const paneSections = () => [...document.querySelectorAll<HTMLElement>("section.conversation.pane")];
const pane = (index: number) => paneSections()[index] as HTMLElement;
const main = () => document.querySelector("main.conversation") as HTMLElement;
const tabIds = (scope: ParentNode = document) =>
  [...scope.querySelectorAll(".session-tab-select")].map((tab) =>
    tab.id.replace("session-tab-", ""),
  );
/** What follows the selected chat: the rail's selected row. */
const selectedChat = () =>
  document.querySelector(".sess.sess-selected")?.getAttribute("data-session-id");
const terminalHost = (scope: ParentNode = document) =>
  scope.querySelector('.terminal-pane-host[data-terminal-tab="t1"]');
const messageBoxes = (scope: HTMLElement = document.body) =>
  within(scope).queryAllByLabelText("Message");
const altKey = (code: string) =>
  act(() => {
    fireEvent.keyDown(document.body, { key: code, code, altKey: true });
  });

async function click(element: Element): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
  await settled();
}

/** jsdom lays nothing out: give `element` a box for the drop zones. */
function stubRect(element: HTMLElement, width: number, height: number): void {
  element.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0 }) as DOMRect;
}

/** The lone pane's row room comes out to `room` (see panesKeys.unit.test.tsx's own `stubRoom`). */
function stubRoom(room: number): void {
  const frame = document.querySelector(".shell-body") as HTMLElement;
  Object.defineProperty(frame, "clientWidth", { configurable: true, value: room + 272 + 1 });
  Object.defineProperty(frame, "clientHeight", { configurable: true, value: 800 });
  act(() => {
    window.dispatchEvent(new Event("resize"));
  });
}

// jsdom's DragEvent carries neither clientX/clientY nor dataTransfer through fireEvent, so a
// plain MouseEvent stands in, as in src/app-tests/shell/panesKeys.unit.test.tsx.
function tabDrag(type: string, x: number, y: number, payload: string): Event {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  const transfer = {
    types: [CHAT_DRAG_TYPE],
    getData: (kind: string) => (kind === CHAT_DRAG_TYPE ? payload : ""),
  };
  Object.defineProperty(event, "dataTransfer", { value: transfer, configurable: true });
  return event;
}

async function dropAt(target: Element, x: number, y: number, payload: string): Promise<void> {
  act(() => {
    target.dispatchEvent(tabDrag("dragover", x, y, payload));
  });
  await act(async () => {
    target.dispatchEvent(tabDrag("drop", x, y, payload));
  });
  await settled();
}

test("a restored terminal tab draws nothing before the first list, then its row with the terminal icon, its state mark and no pin", async () => {
  const fake = fakeTerminals();
  seed(onePane());
  await mount(fake.terminals);

  expect(tabIds()).toEqual([A]);
  expect(document.querySelector(".terminal-tab-lead")).toBeNull();
  expect(document.querySelector("[data-terminal-tab]")).toBeNull();
  expect(selectedChat()).toBe(A);

  await fake.list([row(X, { title: "Build", activity: "working" })]);

  expect(tabIds()).toEqual([A, "t1"]);
  const tab = document.getElementById("session-tab-t1") as HTMLElement;
  // The icon leads and the state follows the title, in the shape and word Live now uses.
  expect(tab.firstElementChild?.className).toBe("session-tab-lead");
  expect(tab.querySelector(".terminal-tab-lead svg")?.getAttribute("aria-hidden")).toBe("true");
  expect(tab.querySelector(".session-tab-label")?.textContent).toBe("Build");
  const mark = tab.querySelector(".session-tab-label + .session-tab-mark .state-mark");
  expect(mark?.getAttribute("data-state")).toBe("working");
  expect(mark?.textContent).toBe("Working");
  expect(selectedChat()).toBe(A);
});

test("a pane showing a still-unlisted terminal tab has an empty body and no message box until the list", async () => {
  const fake = fakeTerminals();
  seed(must(openTerminal(openTab(singlePane(), A), X)));
  await mount(fake.terminals);

  expect(main().querySelector(".pane-body .terminal-pane-empty")).not.toBeNull();
  expect(messageBoxes()).toHaveLength(0);
  expect(screenLog).toEqual([]);

  await fake.list([row(X)]);

  expect(terminalHost(main())).not.toBeNull();
  expect(screenLog).toEqual([`mount ${X}`]);
  expect(messageBoxes()).toHaveLength(0);
});

test("the pane showing a terminal has its body and no message box; choosing a chat tab brings the box back and parks the screen", async () => {
  const fake = fakeTerminals();
  seed(twoPanes());
  await mount(fake.terminals);
  await fake.list([row(X)]);

  expect(paneSections()).toHaveLength(2);
  expect(terminalHost(pane(0))).not.toBeNull();
  expect(messageBoxes(pane(0))).toHaveLength(0);
  expect(messageBoxes(pane(1))).toHaveLength(1);
  expect(screenLog).toEqual([`mount ${X}`]);
  expect(selectedChat()).toBe(B);

  await click(document.getElementById(`session-tab-${A}`) as Element);

  expect(terminalHost()).toBeNull();
  expect(messageBoxes(pane(0))).toHaveLength(1);
  expect(screenLog).toEqual([`mount ${X}`, `unmount ${X}`]);
});

test("the tab's close button closes the tab only: no terminal.close, and the selected chat stays", async () => {
  const fake = fakeTerminals();
  seed(onePane());
  await mount(fake.terminals);
  await fake.list([row(X)]);

  await click(screen.getByRole("button", { name: "Close: PowerShell" }));

  expect(tabIds()).toEqual([A]);
  expect(stored().terminals).toEqual({});
  expect(fake.calls).toEqual([]);
  expect(selectedChat()).toBe(A);
});

test("a terminal tab's menu has exactly Split right, Split down, Move to pane 2, Close pane and End terminal", async () => {
  const fake = fakeTerminals();
  seed(twoPanes());
  await mount(fake.terminals);
  await fake.list([row(X)]);

  await click(screen.getByRole("button", { name: "Tab actions: PowerShell" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Split right",
    "Split down",
    "Move to pane 2",
    "Close pane",
    "End terminal",
  ]);

  await click(screen.getByRole("menuitem", { name: "End terminal" }));
  expect(fake.calls).toEqual([`close ${X}`]);
  expect(stored().terminals).toEqual({ t1: X });

  await fake.list([]);
  expect(tabIds()).not.toContain("t1");
  expect(selectedChat()).toBe(B);
});

test("Close pane from a terminal in front, with no chat selected, opens none of the pane's chats", async () => {
  const fake = fakeTerminals();
  // Pane 1 holds Alpha, X's terminal and Gamma; pane 2 holds Beta.
  seed(openTab(openTab(focusGroup(twoPanes(), "g1"), C), A));
  const socket = await mount(fake.terminals);
  await fake.list([row(X)]);
  await click(screen.getByRole("button", { name: "Close: Alpha" }));
  expect(selectedChat()).toBeUndefined();

  await click(screen.getByRole("button", { name: "Tab actions: PowerShell" }));
  await click(screen.getByRole("menuitem", { name: "Close pane" }));

  expect(tabIds()).toEqual([B]);
  expect(selectedChat()).toBe(B);
  const opened = socket.sent.filter((frame) => frame.type === "session.open");
  expect(opened.map((frame) => frame.session_id)).not.toContain(C);
});

test("a terminal tab dropped on the pane's right edge shows in a new pane, its screen parked before it mounts again", async () => {
  const fake = fakeTerminals();
  seed(onePane());
  await mount(fake.terminals);
  await fake.list([row(X)]);
  altKey("Digit2");
  await settled();
  expect(terminalHost(main())).not.toBeNull();
  stubRect(main(), 1000, 800);
  stubRoom(1000);
  screenLog.length = 0;

  await dropAt(main(), 990, 400, "t1");

  expect(paneSections()).toHaveLength(2);
  expect(tabIds(pane(0))).toEqual([A]);
  expect(tabIds(pane(1))).toEqual(["t1"]);
  expect(terminalHost(pane(1))).not.toBeNull();
  expect(messageBoxes(pane(1))).toHaveLength(0);
  expect(screenLog.filter((entry) => !entry.startsWith("focus"))).toEqual([
    `unmount ${X}`,
    `mount ${X}`,
  ]);
  expect(selectedChat()).toBe(A);
});

test("an ended terminal's Start again starts the same folder, worktree and program, and the same tab shows the new one", async () => {
  const fake = fakeTerminals();
  seed(onePane());
  await mount(fake.terminals);
  await fake.list([
    row(X, {
      title: "Build",
      worktree_id: WORKTREE_ID,
      agent: "claude",
      ended: true,
      exit_code: 1,
    }),
  ]);
  altKey("Digit2");
  await settled();
  expect(screen.getByText("Build ended (exit code 1).")).toBeTruthy();
  expect(messageBoxes()).toHaveLength(0);
  fake.startReply({ terminalId: Y });

  await click(screen.getByRole("button", { name: "Start again" }));

  expect(fake.calls).toEqual([`start ${CODE_ID} ${WORKTREE_ID} claude`, `close ${X}`]);
  expect(stored().terminals).toEqual({ t1: Y });

  await fake.list([row(Y, { title: "Build" })]);
  expect(terminalHost(main())).not.toBeNull();
  expect(screenLog).toContain(`mount ${Y}`);
  expect(selectedChat()).toBe(A);
});

test("an ended terminal's Close sends terminal.close and removes its tab", async () => {
  const fake = fakeTerminals();
  seed(onePane());
  await mount(fake.terminals);
  await fake.list([row(X, { title: "Build", ended: true, exit_code: 0 })]);
  altKey("Digit2");
  await settled();

  await click(screen.getByRole("button", { name: "Close Build" }));

  expect(fake.calls).toEqual([`close ${X}`]);
  expect(stored().terminals).toEqual({});
  expect(tabIds()).toEqual([A]);
  expect(selectedChat()).toBe(A);
});

test("with one pane on screen both tabs are in the strip, and choosing the terminal tab shows it and takes the keyboard", async () => {
  const fake = fakeTerminals();
  seed(onePane());
  await mount(fake.terminals);
  await fake.list([row(X)]);
  expect(paneSections()).toHaveLength(0);
  expect(tabIds()).toEqual([A, "t1"]);
  expect(messageBoxes()).toHaveLength(1);

  await click(document.getElementById("session-tab-t1") as Element);

  expect(terminalHost(main())).not.toBeNull();
  expect(messageBoxes()).toHaveLength(0);
  expect(document.getElementById("session-tab-t1")?.getAttribute("aria-selected")).toBe("true");
  expect(screenLog).toEqual([`mount ${X}`, `focus ${X}`]);
  expect(selectedChat()).toBe(A);
});

test("Alt+W on a showing terminal tab closes it and sends nothing", async () => {
  const fake = fakeTerminals();
  seed(onePane());
  await mount(fake.terminals);
  await fake.list([row(X)]);
  altKey("Digit2");
  await settled();
  expect(terminalHost(main())).not.toBeNull();

  altKey("KeyW");
  await settled();

  expect(terminalHost()).toBeNull();
  expect(tabIds()).toEqual([A]);
  expect(fake.calls).toEqual([]);
  expect(messageBoxes()).toHaveLength(1);
  expect(selectedChat()).toBe(A);
});

test.each([
  ["Ctrl", { ctrlKey: true }],
  ["Cmd", { metaKey: true }],
])(
  "%s+digit to a pane showing a terminal puts the keyboard in its screen",
  async (_name, chord) => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue(
      "metaKey" in chord ? "MacIntel" : "Win32",
    );
    const fake = fakeTerminals();
    seed(twoPanes());
    await mount(fake.terminals);
    await fake.list([row(X)]);
    expect(screenLog).toEqual([`mount ${X}`]);

    act(() => {
      fireEvent.keyDown(document.body, { key: "1", code: "Digit1", ...chord });
    });
    await settled();

    expect(pane(0).hasAttribute("data-focused")).toBe(true);
    expect(screenLog).toEqual([`mount ${X}`, `focus ${X}`]);
    expect(selectedChat()).toBe(B);
  },
);

test("a pointer press in the terminal's body focuses its pane and leaves the selected chat", async () => {
  const fake = fakeTerminals();
  seed(twoPanes());
  await mount(fake.terminals);
  await fake.list([row(X)]);

  await act(async () => {
    fireEvent.pointerDown(terminalHost(pane(0)) as Element);
  });
  await settled();

  expect(pane(0).hasAttribute("data-focused")).toBe(true);
  expect(document.getElementById("session-tab-t1")?.getAttribute("aria-selected")).toBe("true");
  expect(messageBoxes(pane(0))).toHaveLength(0);
  expect(selectedChat()).toBe(B);
});

test("a window without a terminals client drops a restored terminal tab", async () => {
  seed(onePane());
  await mount();

  expect(stored().terminals).toEqual({});
  expect(tabIds()).toEqual([A]);
  expect(document.querySelector("[data-terminal-tab]")).toBeNull();
  expect(selectedChat()).toBe(A);
});

test("a reload showing a terminal tab mounts its screen without taking the keyboard", async () => {
  const first = fakeTerminals();
  seed(onePane());
  await mount(first.terminals);
  await first.list([row(X)]);
  await click(document.getElementById("session-tab-t1") as Element);
  expect(screenLog).toContain(`focus ${X}`);
  const text = window.sessionStorage.getItem(PANES_STORAGE_KEY);
  cleanup();
  screenLog.length = 0;

  window.sessionStorage.setItem(PANES_STORAGE_KEY, text ?? "");
  const second = fakeTerminals();
  await mount(second.terminals);
  await second.list([row(X)]);

  expect(terminalHost(main())).not.toBeNull();
  expect(screenLog).toEqual([`mount ${X}`]);
});
