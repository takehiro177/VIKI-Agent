import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeRest, sessionRow } from "../../accept/m3b/fakes";
import type { BotRow } from "../../clients/messaging/botsApi";
import { serializeLayout } from "../../state/paneFormat";
import { openTab, openTerminal, singlePane } from "../../state/panes";
import type { TerminalsSnapshot } from "../../state/terminals";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import { FAKE_WORKSPACE_ID } from "../../testShell";
import {
  BOT,
  prepared,
  railBots,
  SECOND,
  SESSION,
  settled,
  setup,
  sidebar,
} from "../messaging/botsHarness";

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
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

async function openBot(name: string) {
  await act(async () => {
    fireEvent.click(railBots().getByRole("button", { name: `Open ${name}` }));
  });
  await settled();
}

test("choosing a second Bot cancels the first request and repeated clicks share the pending one", async () => {
  const app = setup();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  app.bots.chat.mockImplementation(async (bot: BotRow) => {
    await (bot.bot_id === BOT ? first : second).promise;
    return {
      bot_id: bot.bot_id,
      state_revision: 1,
      preview: { ...prepared, session_id: bot.chat_session_id },
    };
  });
  await settled();
  await openBot("Planner");
  await openBot("Planner");
  expect(app.bots.chat).toHaveBeenCalledTimes(1);
  await openBot("Researcher");
  expect(app.bots.chat).toHaveBeenCalledTimes(2);
  expect(app.bots.chat.mock.calls[0]?.[1].aborted).toBe(true);

  await act(async () => first.resolve());
  await openBot("Researcher");
  expect(app.bots.chat).toHaveBeenCalledTimes(2);
  expect(app.bots.chat.mock.calls[1]?.[1].aborted).toBe(false);
  await act(async () => second.resolve());
  await settled();
  expect(sessionStorage.getItem("viki.selected")).toBe(SECOND);
  expect(app.socket.sent).not.toContainEqual(
    expect.objectContaining({ type: "session.open", session_id: SESSION }),
  );
});

test("a Bot chosen again after leaving the page and coming back asks again and opens", async () => {
  const app = setup();
  const first = Promise.withResolvers<void>();
  app.bots.chat.mockImplementationOnce(async () => {
    await first.promise;
    return { bot_id: BOT, state_revision: 1, preview: prepared };
  });
  await settled();
  await openBot("Planner");
  for (const name of ["Capabilities", "Chat"]) {
    await act(async () => void fireEvent.click(sidebar().getByRole("button", { name })));
    await settled();
  }
  await openBot("Planner");
  expect(app.bots.chat).toHaveBeenCalledTimes(2);
  expect(app.bots.chat.mock.calls[0]?.[1].aborted).toBe(true);
  expect(sessionStorage.getItem("viki.selected")).toBe(SESSION);
  await act(async () => first.resolve());
});

test("a Bot's chat that is ready late leaves the terminal the user moved to in front", async () => {
  const CHAT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const TERMINAL = "11111111-1111-4111-8111-111111111111";
  const layout = openTerminal(openTab(singlePane(), CHAT), TERMINAL);
  if (!layout) throw new Error("no room for the terminal tab");
  sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(layout, CHAT)));
  const terminals: TerminalsSnapshot = {
    ready: true,
    supported: true,
    windowsBuild: null,
    rows: [
      {
        terminal_id: TERMINAL,
        workspace_id: FAKE_WORKSPACE_ID,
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
      },
    ],
  };
  const app = setup({
    rest: fakeRest({ sessions: [sessionRow({ session_id: CHAT, title: "Alpha" })] }),
    organization: {
      list: async () => [],
      patch: async () => {
        throw new Error("unused");
      },
      remove: async () => true,
    },
    terminals: {
      getSnapshot: () => terminals,
      subscribe: () => () => {},
      agents: async () => null,
      start: async () => ({ code: "unavailable" }),
      close: () => true,
    },
    terminalStreams: { attach: () => () => {}, input() {}, resize() {}, claim() {} },
  });
  const ready = Promise.withResolvers<void>();
  app.bots.chat.mockImplementation(async () => {
    await ready.promise;
    return { bot_id: BOT, state_revision: 1, preview: prepared };
  });
  await settled();
  await openBot("Planner");
  expect(app.bots.chat).toHaveBeenCalledTimes(1);
  const tab = () => document.getElementById("session-tab-t1") as HTMLElement;
  await act(async () => void fireEvent.click(tab()));
  await settled();
  expect(tab().getAttribute("aria-selected")).toBe("true");

  await act(async () => ready.resolve());
  await settled();
  expect(tab().getAttribute("aria-selected")).toBe("true");
  expect(app.socket.sent).not.toContainEqual(
    expect.objectContaining({ type: "session.open", session_id: SESSION }),
  );
});
