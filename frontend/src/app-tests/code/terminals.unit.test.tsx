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
import type { TerminalStreams } from "../../state/terminalStreams";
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
