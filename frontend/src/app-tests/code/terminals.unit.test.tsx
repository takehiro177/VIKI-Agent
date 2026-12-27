/**
 * How App wires terminals into the window now that the Terminals page is gone: a stored
 * `viki.view` of "terminals" opens Chat and the rail lists no Terminals entry (AC12), a notice's
 * `onOpen` goes to Chat and shows the terminal's tab (and does nothing more without tabs), and a
 * terminal's screen is disposed, so `terminal.detach` goes out, only when the terminal is ended
 * here or closed in another window. The client (state/terminals.ts, state/terminalStreams.ts), the
 * screens (TerminalScreens.ts) and the tab routing (terminalTabs.unit.test.tsx) have their own
 * suites; this one pins only App's own glue, so `useTerminalNotices` is stubbed rather than driven
 * through a real desktop notification (jsdom has no Notification API;
 * state/terminalNotices.unit.test.ts already covers that hook's own detection, throttling and
 * permission rules). The New terminal trigger's gating (no client, list not ready, not supported)
 * is pinned by terminalEntry.unit.test.tsx.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, sessionRow } from "../../accept/m3b/fakes";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import type { ProfileApi } from "../../clients/profiles/profileApi";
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
import { createTerminalStreams, type TerminalStreams } from "../../state/terminalStreams";
import type { Terminals, TerminalsSnapshot } from "../../state/terminals";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import { fakeDurable } from "../../testDurable";

const notice: { onOpen: ((id: string) => void) | null } = { onOpen: null };
const seenCalls: string[] = [];
const seen = (id: string) => seenCalls.push(id);

vi.mock("../../state/terminalNotices", () => ({
  useTerminalNotices: (options: TerminalNoticeOptions) => {
    notice.onOpen = options.onOpen;
    return { unread: new Set<string>(), seen };
  },
}));

beforeEach(() => {
  window.sessionStorage.clear();
  notice.onOpen = null;
  seenCalls.length = 0;
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

const CODE_ID = "55555555-5555-4555-8555-555555555555";
const CHAT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function row(overrides: Partial<TerminalRow> = {}): TerminalRow {
  return {
    terminal_id: "11111111-1111-4111-8111-111111111111",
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

/** A static client: the scenarios using it need no snapshot that changes after mount. */
function fakeTerminals(snapshot: TerminalsSnapshot): Terminals {
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    agents: async () => null,
    start: async () => ({ code: "unavailable" }),
    close: () => false,
  };
}

const READY: TerminalsSnapshot = { ready: true, supported: true, windowsBuild: null, rows: [] };

const terminalStreams: TerminalStreams = {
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

/** A profile client gives the rail an Agents destination: a page other than Chat to go to. */
const profileApi = (): ProfileApi => ({
  list: vi.fn().mockResolvedValue([]),
  get: vi.fn(),
  create: vi.fn(),
  revise: vi.fn(),
  archive: vi.fn(),
  duplicate: vi.fn(),
  compare: vi.fn(),
});

async function settled(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index++) await Promise.resolve();
  });
}

function must(l: PaneLayout | null): PaneLayout {
  if (!l) throw new Error("no room for the terminal tab");
  return l;
}

/** The chat's tab, then a tab per terminal, with the chat active. */
function chatAnd(...ids: string[]): PaneLayout {
  const withTerminals = ids.reduce(
    (l, id) => must(openTerminal(l, id)),
    openTab(singlePane(), CHAT),
  );
  return openTab(withTerminals, CHAT);
}

function seed(l: PaneLayout): void {
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(l));
}

function stored(): PaneLayout | null {
  return parseLayout(window.sessionStorage.getItem(PANES_STORAGE_KEY));
}

const chatSessions = () => [sessionRow({ session_id: CHAT, title: "Planning" })];
const onChat = () =>
  screen.getByRole("button", { name: "Chat" }).getAttribute("aria-current") === "page";

test("AC12: a stored Terminals view opens Chat, the rail lists no Terminals entry, and the terminal tabs survive the reload", async () => {
  const target = "22222222-2222-4222-8222-222222222222";
  seed(chatAnd(target));
  window.sessionStorage.setItem("viki.view", JSON.stringify({ view: "terminals" }));
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={fakeRest({ sessions: chatSessions() })}
      durable={fakeDurable()}
      organization={organization()}
      terminals={fakeTerminals({ ...READY, rows: [row({ terminal_id: target, ended: true })] })}
      terminalStreams={terminalStreams}
    />,
  );
  act(() => socket.open());
  await settled();

  expect(onChat()).toBe(true);
  expect(screen.queryByRole("button", { name: /Terminals/ })).toBeNull();
  expect(screen.queryByRole("heading", { name: "Terminals" })).toBeNull();
  expect(JSON.parse(window.sessionStorage.getItem("viki.view") ?? "null").view).toBe("chat");
  expect(stored()?.terminals).toEqual({ t1: target });
});

test("a terminal notice opens Chat from another page, shows that terminal's tab and marks it read", async () => {
  const target = row({
    terminal_id: "22222222-2222-4222-8222-222222222222",
    title: "Claude Code",
    // Ended, so the pane shows EndedBanner rather than mounting a real xterm screen (jsdom
    // cannot render one; TerminalScreens.ts's own header explains why).
    ended: true,
    exit_code: 0,
  });
  seed(chatAnd());
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={fakeRest({ sessions: chatSessions() })}
      durable={fakeDurable()}
      organization={organization()}
      profileApi={profileApi()}
      terminals={fakeTerminals({ ...READY, rows: [row(), target] })}
      terminalStreams={terminalStreams}
    />,
  );
  act(() => socket.open());
  await settled();
  fireEvent.click(screen.getByRole("button", { name: /^Agents/ }));
  await settled();
  expect(onChat()).toBe(false);

  if (!notice.onOpen) throw new Error("App did not pass onOpen to useTerminalNotices");
  act(() => notice.onOpen?.(target.terminal_id));
  await settled();

  expect(onChat()).toBe(true);
  expect(stored()?.terminals).toEqual({ t1: target.terminal_id });
  const layout = stored();
  expect(layout && focusedGroup(layout).active).toBe("t1");
  const tab = screen.getAllByRole("tab").find((el) => el.textContent?.includes("Claude Code"));
  expect(tab?.getAttribute("aria-selected")).toBe("true");
  expect(seenCalls).toContain(target.terminal_id);
});

test("in a window without tabs a terminal notice opens Chat and does nothing more", async () => {
  const target = row({ terminal_id: "22222222-2222-4222-8222-222222222222", ended: true });
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={fakeRest({ sessions: chatSessions() })}
      durable={fakeDurable()}
      profileApi={profileApi()}
      terminals={fakeTerminals({ ...READY, rows: [target] })}
      terminalStreams={terminalStreams}
    />,
  );
  act(() => socket.open());
  await settled();
  fireEvent.click(screen.getByRole("button", { name: /^Agents/ }));
  await settled();
  expect(onChat()).toBe(false);

  act(() => notice.onOpen?.(target.terminal_id));
  await settled();

  expect(onChat()).toBe(true);
  expect(stored()?.terminals ?? {}).toEqual({});
  expect(screen.queryByRole("heading", { name: "Terminals" })).toBeNull();
});

const ALPHA = "33333333-3333-4333-8333-333333333333";
const BETA = "44444444-4444-4444-8444-444444444444";

/** A client whose list moves on as the server's `terminal.list` pushes do: `publish` is another
 * window's close, and `close` answers as the server does, by pushing the list without it. */
function liveTerminals(rows: readonly TerminalRow[]) {
  let snapshot: TerminalsSnapshot = { ready: true, supported: true, windowsBuild: null, rows };
  const listeners = new Set<() => void>();
  function publish(next: readonly TerminalRow[]): void {
    snapshot = { ...snapshot, rows: next };
    for (const listener of [...listeners]) listener();
  }
  const terminals: Terminals = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    agents: async () => null,
    start: async () => ({ code: "unavailable" }),
    close(terminalId) {
      queueMicrotask(() => publish(snapshot.rows.filter((one) => one.terminal_id !== terminalId)));
      return true;
    },
  };
  return { terminals, publish };
}

/** App with the chat and the tabs of Alpha (t1) and Beta (t2), each shown once so each has a
 * screen (Alpha parked, Beta on screen): the real TerminalScreens (xterm runs in jsdom,
 * unpainted) and the real streams, whose messages land in the fake socket's `sent`. */
async function showAlphaAndBeta() {
  seed(chatAnd(ALPHA, BETA));
  const { viki, socket } = fakeViki();
  const live = liveTerminals([
    row({ terminal_id: ALPHA, title: "Alpha" }),
    row({ terminal_id: BETA, title: "Beta" }),
  ]);
  render(
    <App
      viki={viki}
      rest={fakeRest({ sessions: chatSessions() })}
      durable={fakeDurable()}
      organization={organization()}
      terminals={live.terminals}
      terminalStreams={createTerminalStreams(viki.client)}
    />,
  );
  act(() => socket.open());
  await settled();
  for (const tab of ["t1", "t2"]) {
    fireEvent.click(document.getElementById(`session-tab-${tab}`) as Element);
    await settled();
  }
  const sent = (type: string) =>
    socket.sent.filter((message) => message.type === type).map((message) => message.terminal_id);
  expect(sent("terminal.attach")).toEqual([ALPHA, BETA]);
  expect(sent("terminal.detach")).toEqual([]);
  return { publish: live.publish, detached: () => sent("terminal.detach") };
}

test("ending a terminal disposes its screen, so terminal.detach goes out; closing its tab alone does not", async () => {
  const { detached } = await showAlphaAndBeta();
  fireEvent.click(screen.getByRole("button", { name: "Close: Beta" }));
  await settled();
  expect(detached()).toEqual([]);

  fireEvent.click(screen.getByRole("button", { name: "Tab actions: Alpha" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "End terminal" }));
  await settled();
  expect(detached()).toEqual([ALPHA]);
});

test("a terminal another window closed is disposed here too, and its tab goes", async () => {
  const { publish, detached } = await showAlphaAndBeta();
  act(() => publish([row({ terminal_id: BETA, title: "Beta" })]));
  await settled();
  expect(detached()).toEqual([ALPHA]);
  expect(stored()?.terminals).toEqual({ t2: BETA });
});
