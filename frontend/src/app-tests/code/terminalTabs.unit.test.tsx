/**
 * How App routes terminal tabs in the pane layout: which restored tabs survive the first
 * `terminal.list`, which later lists drop, what closing, ending and starting again do to a tab,
 * where a notice opens its terminal, and that none of it changes the selected chat (read off the
 * rail's selected row). The layout is read back from the window's own `viki.panes` text; actions
 * go through what App draws (the tab menu, the ended pane) or a notice's `onOpen`.
 * `useTerminalNotices` is stubbed to capture what App passes it (its own suite covers the hook),
 * and `TerminalScreens` is a no-op (terminalPanes.unit.test.tsx pins what the pane does with it).
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { FakeSocket, fakeRest, sessionRow } from "../../accept/m3b/fakes";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import { parseLayout, serializeLayout } from "../../state/paneFormat";
import {
  focusedGroup,
  openTab,
  openTerminal,
  type PaneLayout,
  singlePane,
} from "../../state/panes";
import type { TerminalNoticeOptions } from "../../state/terminalNotices";
import type { TerminalRow } from "../../state/terminalProtocol";
import type { TerminalStreams } from "../../state/terminalStreams";
import type { StartTerminalResult, Terminals, TerminalsSnapshot } from "../../state/terminals";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import { createViki } from "../../state/viki";
import { fakeDurable } from "../../testDurable";

const notices: { options: TerminalNoticeOptions | null } = { options: null };
const seenIds: string[] = [];
const seen = (id: string) => {
  seenIds.push(id);
};

vi.mock("../../state/terminalNotices", () => ({
  useTerminalNotices: (options: TerminalNoticeOptions) => {
    notices.options = options;
    return { unread: new Set<string>(), seen };
  },
}));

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

beforeEach(() => {
  window.sessionStorage.clear();
  window.localStorage.clear();
  notices.options = null;
  seenIds.length = 0;
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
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
  function list(rows: readonly TerminalRow[]): void {
    act(() => {
      snapshot = { ...snapshot, ready: true, rows };
      for (const listener of [...listeners]) listener();
    });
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

function mount(terminals: Terminals) {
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
        ],
      })}
      durable={fakeDurable()}
      organization={organization()}
      terminals={terminals}
      terminalStreams={streams}
    />,
  );
  act(() => socket.open());
  return { socket, viki };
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

/** Alpha's tab, then a tab per terminal, with Alpha active: the restore selects Alpha. */
function alphaAnd(...ids: string[]): PaneLayout {
  const withTerminals = ids.reduce((l, id) => must(openTerminal(l, id)), openTab(singlePane(), A));
  return openTab(withTerminals, A);
}

function seed(l: PaneLayout): void {
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(l));
}

function stored(): PaneLayout {
  const l = parseLayout(window.sessionStorage.getItem(PANES_STORAGE_KEY));
  if (!l) throw new Error("no layout in viki.panes");
  return l;
}

/** What follows the selected chat: the rail's selected row (the strip selects a shown terminal). */
const selectedTab = () =>
  document.querySelector(".sess.sess-selected")?.getAttribute("data-session-id") ?? undefined;
const opened = (socket: FakeSocket) =>
  socket.sent.filter((frame) => frame.type === "session.open").map((frame) => frame.session_id);
const altKey = (code: string) =>
  fireEvent.keyDown(document.body, { key: code, code, altKey: true });

test("a restored terminal tab waits for the first list, which keeps it only when it names its terminal", async () => {
  const fake = fakeTerminals();
  seed(alphaAnd(X, Y));
  mount(fake.terminals);
  await settled();
  expect(stored().terminals).toEqual({ t1: X, t2: Y });
  expect(selectedTab()).toBe(A);

  fake.list([row(X)]);
  await settled();

  expect(stored().terminals).toEqual({ t1: X });
  expect(selectedTab()).toBe(A);
});

test("a restored layout whose pane shows a terminal opens no chat for the terminal and selects the pane's chat", async () => {
  const fake = fakeTerminals();
  seed(must(openTerminal(openTab(singlePane(), A), X)));
  const { socket } = mount(fake.terminals);
  await settled();

  expect(opened(socket)).not.toContain("t1");
  // The sidebar keeps following the chat while a terminal tab is in front, after a reload too.
  expect(selectedTab()).toBe(A);
  expect(focusedGroup(stored()).active).toBe("t1");
});

test("a terminal that was listed and then leaves the list loses its tab", async () => {
  const fake = fakeTerminals();
  seed(alphaAnd(X));
  mount(fake.terminals);
  await settled();
  fake.list([row(X)]);
  await settled();
  expect(stored().terminals).toEqual({ t1: X });

  fake.list([]);
  await settled();

  expect(stored().terminals).toEqual({});
  expect(selectedTab()).toBe(A);
});

test("a start whose reply arrives before the list keeps its tab until its terminal has come and gone", async () => {
  const fake = fakeTerminals();
  seed(alphaAnd());
  mount(fake.terminals);
  await settled();
  fake.list([row(X)]);
  await settled();

  // A notice's Open is the drawn caller `openTerminalTab` has until New terminal draws one.
  act(() => notices.options?.onOpen(Y));
  await settled();
  expect(stored().terminals).toEqual({ t1: Y });
  fake.list([row(X, { activity: "working" })]);
  await settled();
  expect(stored().terminals).toEqual({ t1: Y });

  fake.list([row(X), row(Y)]);
  await settled();
  expect(stored().terminals).toEqual({ t1: Y });

  fake.list([row(X)]);
  await settled();
  expect(stored().terminals).toEqual({});
  expect(selectedTab()).toBe(A);
});

test("opening a terminal that already has a tab activates that tab instead of adding one", async () => {
  const fake = fakeTerminals();
  seed(alphaAnd(X));
  mount(fake.terminals);
  await settled();
  fake.list([row(X)]);
  await settled();
  expect(focusedGroup(stored()).active).toBe(A);

  act(() => notices.options?.onOpen(X));
  await settled();

  expect(stored().terminals).toEqual({ t1: X });
  expect(focusedGroup(stored()).tabs).toEqual([A, "t1"]);
  expect(focusedGroup(stored()).active).toBe("t1");
  expect(selectedTab()).toBe(A);
});

test("Alt+digit shows a terminal tab and Alt+W closes it without terminal.close or a new selection", async () => {
  const fake = fakeTerminals();
  seed(alphaAnd(X));
  mount(fake.terminals);
  await settled();
  fake.list([row(X)]);
  await settled();

  altKey("Digit2");
  await settled();
  expect(focusedGroup(stored()).active).toBe("t1");
  expect(selectedTab()).toBe(A);

  altKey("KeyW");
  await settled();

  expect(stored().terminals).toEqual({});
  expect(focusedGroup(stored()).active).toBe(A);
  expect(fake.calls).toEqual([]);
  expect(fake.terminals.getSnapshot().rows.map((one) => one.terminal_id)).toEqual([X]);
  expect(selectedTab()).toBe(A);
});

test("End terminal sends terminal.close, and the tab goes once the list drops the terminal", async () => {
  const fake = fakeTerminals();
  seed(alphaAnd(X));
  mount(fake.terminals);
  await settled();
  fake.list([row(X)]);
  await settled();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Tab actions: PowerShell" }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: "End terminal" }));
  });
  expect(fake.calls).toEqual([`close ${X}`]);
  expect(stored().terminals).toEqual({ t1: X });

  fake.list([]);
  await settled();

  expect(stored().terminals).toEqual({});
  expect(selectedTab()).toBe(A);
});

test("Start again starts the same folder, worktree and program, rebinds the same tab, then closes the ended one", async () => {
  const fake = fakeTerminals();
  seed(alphaAnd(X));
  mount(fake.terminals);
  await settled();
  fake.list([row(X, { worktree_id: WORKTREE_ID, agent: "claude", ended: true, exit_code: 1 })]);
  await settled();
  fake.startReply({ terminalId: Y });
  altKey("Digit2");
  await settled();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Start again" }));
  });
  await settled();

  expect(fake.calls).toEqual([`start ${CODE_ID} ${WORKTREE_ID} claude`, `close ${X}`]);
  expect(stored().terminals).toEqual({ t1: Y });
  expect(selectedTab()).toBe(A);
});

test("a terminal notice opens Chat with that terminal's tab, reusing a tab it already has", async () => {
  const fake = fakeTerminals();
  seed(alphaAnd(X));
  mount(fake.terminals);
  await settled();
  fake.list([row(X), row(Y)]);
  await settled();
  act(() => notices.options?.onOpen(X));
  await settled();

  expect(stored().terminals).toEqual({ t1: X });
  expect(focusedGroup(stored()).active).toBe("t1");

  act(() => notices.options?.onOpen(Y));
  await settled();

  expect(stored().terminals).toEqual({ t1: X, t2: Y });
  expect(focusedGroup(stored()).active).toBe("t2");
  expect(selectedTab()).toBe(A);
});

test("a terminal's notice counts as on screen only while its tab is active in the pane shown", async () => {
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  const fake = fakeTerminals();
  seed(alphaAnd(X));
  mount(fake.terminals);
  await settled();
  fake.list([row(X)]);
  await settled();
  expect(notices.options?.onScreen(X)).toBe(false);

  altKey("Digit2");
  await settled();

  expect(notices.options?.onScreen(X)).toBe(true);
});

test("a reload that left a terminal tab active keeps it on screen when the selected chat's session reopens", async () => {
  const fake = fakeTerminals();
  seed(must(openTerminal(openTab(singlePane(), A), X)));
  window.sessionStorage.setItem("viki.selected", A);
  const { viki } = mount(fake.terminals);
  await settled();
  fake.list([row(X)]);
  await settled();
  expect(focusedGroup(stored()).active).toBe("t1");

  act(() => viki.actions.openSession(A));
  await settled();

  expect(focusedGroup(stored()).active).toBe("t1");
  expect(focusedGroup(stored()).tabs).toEqual([A, "t1"]);
  expect(selectedTab()).toBe(A);
  expect(screen.queryAllByLabelText("Message")).toHaveLength(0);
});

/** X's tab shown in the focused window, with the seen calls made so far forgotten. */
async function showingX(focus: boolean) {
  const hasFocus = vi.spyOn(document, "hasFocus").mockReturnValue(focus);
  const fake = fakeTerminals();
  seed(alphaAnd(X));
  mount(fake.terminals);
  await settled();
  fake.list([row(X)]);
  await settled();
  altKey("Digit2");
  await settled();
  expect(focusedGroup(stored()).active).toBe("t1");
  seenIds.length = 0;
  return hasFocus;
}

test("the window getting its focus back marks the terminal on screen seen", async () => {
  const hasFocus = await showingX(false);
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(seenIds).toEqual([]);

  hasFocus.mockReturnValue(true);
  act(() => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(seenIds).toEqual([X]);
});

test("the document becoming visible again marks the terminal on screen seen", async () => {
  const hasFocus = await showingX(false);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(seenIds).toEqual([]);

  hasFocus.mockReturnValue(true);
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(seenIds).toEqual([X]);
});

test("a click on the terminal tab already shown marks it seen", async () => {
  await showingX(true);
  await act(async () => {
    fireEvent.click(document.getElementById("session-tab-t1") as Element);
  });
  expect(seenIds).toContain(X);
});

test("a restored chat that has no tab in the layout still opens", async () => {
  const fake = fakeTerminals();
  seed(must(openTerminal(singlePane(), X)));
  window.sessionStorage.setItem("viki.selected", A);
  const { viki } = mount(fake.terminals);
  await settled();
  fake.list([row(X)]);
  await settled();

  act(() => viki.actions.openSession(A));
  await settled();

  expect(focusedGroup(stored()).tabs).toContain(A);
  expect(selectedTab()).toBe(A);
});

test("closing the active terminal tab brings the selected chat back, not the tab beside it", async () => {
  const fake = fakeTerminals();
  seed(openTab(must(openTerminal(openTab(openTab(singlePane(), A), B), X)), A));
  mount(fake.terminals);
  await settled();
  fake.list([row(X)]);
  await settled();
  expect(selectedTab()).toBe(A);
  altKey("Digit3");
  await settled();
  expect(focusedGroup(stored()).tabs).toEqual([A, B, "t1"]);
  expect(focusedGroup(stored()).active).toBe("t1");

  altKey("KeyW");
  await settled();

  expect(focusedGroup(stored()).tabs).toEqual([A, B]);
  expect(focusedGroup(stored()).active).toBe(A);
  expect(selectedTab()).toBe(A);
});

test("a dead terminal tab that was active in a restore hands the pane to its neighbour chat, which stays the selection", async () => {
  const fake = fakeTerminals();
  seed(must(openTerminal(openTab(singlePane(), A), X)));
  const { socket } = mount(fake.terminals);
  await settled();
  expect(selectedTab()).toBe(A);

  fake.list([]);
  await settled();

  expect(stored().terminals).toEqual({});
  expect(focusedGroup(stored()).active).toBe(A);
  expect(opened(socket)).toContain(A);
  expect(selectedTab()).toBe(A);
});

test.each([
  ["working", true],
  ["waiting", true],
  ["idle", false],
  [null, false],
] as const)("closing the window with a terminal that is %s asks: %s", async (activity, asks) => {
  const fake = fakeTerminals();
  mount(fake.terminals);
  await settled();
  fake.list([row(X, { activity })]);
  const leaving = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(leaving);
  expect(leaving.defaultPrevented).toBe(asks);
});
