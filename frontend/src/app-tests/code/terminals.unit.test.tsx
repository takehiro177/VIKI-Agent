/**
 * How App wires the Terminals rail destination into the window: `terminals`/`terminalStreams`
 * gate the rail button and the view, a notice's `onOpen` navigates and selects, and the view
 * itself is restorable. The client (state/terminals.ts, state/terminalStreams.ts), the screens
 * (TerminalScreens.ts) and the view (TerminalsView.tsx) each have their own suite; this one pins
 * only App's own glue, so `useTerminalNotices` is stubbed rather than driven through a real
 * desktop notification (jsdom has no Notification API; state/terminalNotices.unit.test.ts already
 * covers that hook's own detection, throttling and permission rules).
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki } from "../../accept/m3b/fakes";
import type { TerminalNoticeOptions } from "../../state/terminalNotices";
import type { TerminalRow } from "../../state/terminalProtocol";
import { createTerminalStreams, type TerminalStreams } from "../../state/terminalStreams";
import type { Terminals, TerminalsSnapshot } from "../../state/terminals";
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

/** A static client: none of this file's scenarios need a snapshot that changes after mount. */
function fakeTerminals(snapshot: TerminalsSnapshot): Terminals {
  return {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    agents: async () => null,
    start: async () => ({ code: "unavailable" }),
    close: () => false,
  };
}

const terminalStreams: TerminalStreams = {
  attach: () => () => {},
  input: () => {},
  resize: () => {},
};

async function settled(): Promise<void> {
  await act(async () => {
    for (let index = 0; index < 8; index++) await Promise.resolve();
  });
}

test("without terminals and terminalStreams the rail shows no Terminals button", async () => {
  const { viki, socket } = fakeViki();
  render(<App viki={viki} rest={fakeRest()} durable={fakeDurable()} />);
  act(() => socket.open());
  await settled();
  expect(screen.queryByRole("button", { name: /Terminals/ })).toBeNull();
});

test.each<[string, TerminalsSnapshot]>([
  ["not ready", { ready: false, supported: true, windowsBuild: null, rows: [] }],
  ["not supported", { ready: true, supported: false, windowsBuild: null, rows: [] }],
])("with the client, a list that is %s shows no Terminals button", async (_case, snapshot) => {
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={fakeRest()}
      durable={fakeDurable()}
      terminals={fakeTerminals(snapshot)}
      terminalStreams={terminalStreams}
    />,
  );
  act(() => socket.open());
  await settled();
  expect(screen.queryByRole("button", { name: /Terminals/ })).toBeNull();
});

test("a ready, supported list shows the Terminals button with its waiting count", async () => {
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={fakeRest()}
      durable={fakeDurable()}
      terminals={fakeTerminals({
        ready: true,
        supported: true,
        windowsBuild: null,
        rows: [row({ activity: "waiting" }), row({ terminal_id: "ok", activity: "idle" })],
      })}
      terminalStreams={terminalStreams}
    />,
  );
  act(() => socket.open());
  await settled();
  const button = screen.getByRole("button", { name: "Terminals, 1 need you" });
  expect(button.querySelector(".rail-count")?.textContent).toBe("1");
});

test("clicking Terminals navigates to its view", async () => {
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={fakeRest()}
      durable={fakeDurable()}
      terminals={fakeTerminals({ ready: true, supported: true, windowsBuild: null, rows: [] })}
      terminalStreams={terminalStreams}
    />,
  );
  act(() => socket.open());
  await settled();

  fireEvent.click(screen.getByRole("button", { name: "Terminals" }));
  await settled();

  expect(screen.getByRole("heading", { name: "Terminals" })).toBeTruthy();
});

test("opening a terminal notice navigates to the view, selects that terminal and marks it read", async () => {
  const { viki, socket } = fakeViki();
  const target = row({
    terminal_id: "22222222-2222-4222-8222-222222222222",
    title: "Claude Code",
    // Ended, so the pane shows EndedBanner rather than mounting a real xterm screen (jsdom
    // cannot render one; TerminalScreens.ts's own header explains why).
    ended: true,
    exit_code: 0,
  });
  render(
    <App
      viki={viki}
      rest={fakeRest()}
      durable={fakeDurable()}
      terminals={fakeTerminals({
        ready: true,
        supported: true,
        windowsBuild: null,
        rows: [row(), target],
      })}
      terminalStreams={terminalStreams}
    />,
  );
  act(() => socket.open());
  await settled();

  if (!notice.onOpen) throw new Error("App did not pass onOpen to useTerminalNotices");
  act(() => notice.onOpen?.(target.terminal_id));
  await settled();

  expect(screen.getByRole("heading", { name: "Terminals" })).toBeTruthy();
  const tab = screen.getAllByRole("tab").find((el) => el.textContent?.includes("Claude Code"));
  if (!tab) throw new Error("no tab rendered for the notice's terminal");
  expect(tab.getAttribute("aria-selected")).toBe("true");
  expect(seenCalls).toContain(target.terminal_id);
});

test("a reload restores the Terminals view", async () => {
  const { viki: firstViki, socket: firstSocket } = fakeViki();
  const { unmount } = render(
    <App
      viki={firstViki}
      rest={fakeRest()}
      durable={fakeDurable()}
      terminals={fakeTerminals({ ready: true, supported: true, windowsBuild: null, rows: [] })}
      terminalStreams={terminalStreams}
    />,
  );
  act(() => firstSocket.open());
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Terminals" }));
  await settled();
  unmount();

  // A fresh mount, as a reload starts: its own viki and terminals client, the same
  // sessionStorage (cleared only by this file's afterEach, not by the unmount above).
  const { viki: secondViki, socket: secondSocket } = fakeViki();
  render(
    <App
      viki={secondViki}
      rest={fakeRest()}
      durable={fakeDurable()}
      terminals={fakeTerminals({ ready: true, supported: true, windowsBuild: null, rows: [] })}
      terminalStreams={terminalStreams}
    />,
  );
  act(() => secondSocket.open());
  await settled();

  expect(screen.getByRole("heading", { name: "Terminals" })).toBeTruthy();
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

/** App on the Terminals view with Alpha and Beta, each shown once so each has a screen (Alpha
 * parked, Beta on screen): the real TerminalScreens (xterm runs in jsdom, unpainted) and the real
 * streams, whose messages land in the fake socket's `sent`. */
async function showAlphaAndBeta() {
  const { viki, socket } = fakeViki();
  const live = liveTerminals([
    row({ terminal_id: ALPHA, title: "Alpha" }),
    row({ terminal_id: BETA, title: "Beta" }),
  ]);
  render(
    <App
      viki={viki}
      rest={fakeRest()}
      durable={fakeDurable()}
      terminals={live.terminals}
      terminalStreams={createTerminalStreams(viki.client)}
    />,
  );
  act(() => socket.open());
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Terminals" }));
  await settled();
  for (const title of ["Alpha", "Beta"]) {
    fireEvent.click(screen.getByRole("tab", { name: new RegExp(title) }));
    await settled();
  }
  const sent = (type: string) =>
    socket.sent.filter((message) => message.type === type).map((message) => message.terminal_id);
  expect(sent("terminal.attach")).toEqual([ALPHA, BETA]);
  expect(sent("terminal.detach")).toEqual([]);
  return { publish: live.publish, detached: () => sent("terminal.detach") };
}

test("closing a terminal's tab disposes its screen, so terminal.detach goes out", async () => {
  const { detached } = await showAlphaAndBeta();
  fireEvent.click(screen.getByRole("button", { name: "Close Beta" }));
  await settled();
  expect(detached()).toEqual([BETA]);
});

test("a terminal another window closed is disposed here too", async () => {
  const { publish, detached } = await showAlphaAndBeta();
  act(() => publish([row({ terminal_id: BETA, title: "Beta" })]));
  await settled();
  expect(detached()).toEqual([ALPHA]);
});
