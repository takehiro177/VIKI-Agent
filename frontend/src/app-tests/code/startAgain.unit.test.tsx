import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, sessionRow } from "../../accept/m3b/fakes";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import { serializeLayout } from "../../state/paneFormat";
import { openTab, openTerminal, singlePane } from "../../state/panes";
import type { TerminalRow } from "../../state/terminalProtocol";
import type { TerminalStreams } from "../../state/terminalStreams";
import type { StartTerminalResult, Terminals, TerminalsSnapshot } from "../../state/terminals";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import { fakeDurable } from "../../testDurable";

vi.mock("../../state/terminalNotices", () => ({
  useTerminalNotices: () => ({ unread: new Set<string>(), seen: () => {} }),
}));
vi.mock("../../components/Terminals/TerminalScreens", () => ({
  TerminalScreens: class {
    mount(): void {}
    unmount(): void {}
    focus(): void {}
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
});
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
  vi.restoreAllMocks();
});

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CODE_ID = "55555555-5555-4555-8555-555555555555";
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

const streams: TerminalStreams = {
  attach: () => () => {},
  claim: () => {},
  input: () => {},
  resize: () => {},
};
const organization: SessionMetadataApi = {
  list: async () => [],
  patch: async () => {
    throw new Error("unused");
  },
  remove: async () => true,
};
async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

test("Start again closes the new terminal if its tab closed before it started", async () => {
  let snapshot: TerminalsSnapshot = { ready: false, supported: true, windowsBuild: null, rows: [] };
  const listeners = new Set<() => void>();
  const close = vi.fn(() => true);
  const start = Promise.withResolvers<StartTerminalResult>();
  const terminals: Terminals = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    agents: async () => null,
    start: vi.fn(() => start.promise),
    close,
  };
  const list = (rows: readonly TerminalRow[]) =>
    act(() => {
      snapshot = { ...snapshot, ready: true, rows };
      for (const l of [...listeners]) l();
    });
  const layout = openTab(openTerminal(openTab(singlePane(), A), X) ?? singlePane(), A);
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(layout));
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={fakeRest({ sessions: [sessionRow({ session_id: A, title: "Alpha" })] })}
      durable={fakeDurable()}
      organization={organization}
      terminals={terminals}
      terminalStreams={streams}
    />,
  );
  act(() => socket.open());
  await settled();
  list([row(X, { ended: true, exit_code: 1, title: "Old shell" })]);
  await settled();
  fireEvent.keyDown(document.body, { key: "Digit2", code: "Digit2", altKey: true });
  await settled();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Start again" }));
  });
  // The owner closes the terminal tab (Alt+W) while the start is still running.
  fireEvent.keyDown(document.body, { key: "w", code: "KeyW", altKey: true });
  await settled();
  expect(terminals.start).toHaveBeenCalledTimes(1);
  expect(close).not.toHaveBeenCalled();
  await act(async () => start.resolve({ terminalId: Y }));
  await settled();
  expect(close).toHaveBeenCalledExactlyOnceWith(Y);
});
