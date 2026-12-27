/**
 * Ctrl+P (the file finder) and the right sidebar's About line as App wires them: Ctrl+P opens
 * `FilePalette` for the chat's project folder only while the chat view shows with no thread in
 * front, and it leaves the key to the browser or the terminal otherwise (no `preventDefault`); a
 * pick opens a kept tab and Esc closes. The About line names the chat the sidebar follows while a
 * file or terminal tab is in front, and is absent with the chat or a thread in front.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import type { EditorHandle, EditorOptions } from "../../components/Workbench/codemirror";
import { parseLayout, serializeLayout } from "../../state/paneFormat";
import {
  openFileTab,
  openTab,
  openTerminal,
  openThread,
  type PaneLayout,
  singlePane,
} from "../../state/panes";
import type { TerminalRow } from "../../state/terminalProtocol";
import type { TerminalStreams } from "../../state/terminalStreams";
import type { Terminals } from "../../state/terminals";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import type { ToolRowView } from "../../state/view";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";

// The lazy editor is faked, as fileTabs.unit.test.tsx does.
vi.mock("../../components/Workbench/codemirror", () => ({
  createEditor: async (options: EditorOptions): Promise<EditorHandle> => {
    const area = document.createElement("textarea");
    area.value = options.text;
    options.parent.append(area);
    return {
      text: () => area.value,
      setText: (text) => {
        area.value = text;
      },
      setBase: () => {},
      setWrap: () => {},
      setFontSize: () => {},
      focus: () => area.focus(),
      destroy: () => area.remove(),
    };
  },
  codeTokens: async () => [],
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

const CHAT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const W = "55555555-5555-4555-8555-555555555555";
const X = "11111111-1111-4111-8111-111111111111";
const THREAD = "77777777-7777-4777-8777-777777777777";
const alpha = workspaceFixture({
  workspace_id: W,
  kind: "code",
  name: "Alpha",
  root: "D:\\Code\\Alpha",
  root_physical_id: "physical-Alpha",
});

beforeEach(() => {
  window.sessionStorage.clear();
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: 1440 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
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

function codeApi(): CodeApi {
  return {
    tree: vi.fn<CodeApi["tree"]>(async (_id, path) => ({
      path,
      entries: [],
      truncated: false,
    })),
    file: vi.fn<CodeApi["file"]>(async (_id, path) => ({
      path,
      size: 10,
      sha256: "a".repeat(64),
      encoding: "utf-8",
      newline: "lf",
      text: "first line",
      reason: null,
    })),
    changes: vi.fn<CodeApi["changes"]>(async () => ({
      state: "ready",
      branch: "main",
      head: "abcdef123456",
      detached: false,
      upstream: null,
      ahead: null,
      behind: null,
      entries: [],
      truncated: false,
    })),
    diff: vi.fn<CodeApi["diff"]>(async (_id, path) => ({ path, text: "", reason: null })),
    search: vi.fn<CodeApi["search"]>(async () => ({ hits: ["src/a.ts"], truncated: false })),
    save: vi.fn(),
  };
}

const row: TerminalRow = {
  terminal_id: X,
  workspace_id: W,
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
};
const terminalsSnapshot = { ready: true, supported: true, windowsBuild: null, rows: [row] };
const terminals: Terminals = {
  getSnapshot: () => terminalsSnapshot,
  subscribe: () => () => {},
  agents: async () => null,
  start: async () => ({ code: "unavailable" }),
  close: () => true,
};
const streams: TerminalStreams = {
  attach: () => () => {},
  input: () => {},
  resize: () => {},
  claim: () => {},
};

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

function must(l: PaneLayout | null): PaneLayout {
  if (!l) throw new Error("no room for the tab");
  return l;
}

const chatPane = (extra: (l: PaneLayout) => PaneLayout = (l) => l) =>
  extra(openTab(singlePane(), CHAT));

async function mount(
  options: { stored?: PaneLayout; project?: boolean; app?: Partial<AppProps> } = {},
) {
  if (options.stored)
    window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(options.stored));
  const withProject = options.project ?? true;
  const fake = fakeViki();
  const shell = fakeShellApi({
    settings: settingsFixture({ "onboarding.completed": true }),
    capabilities: capabilitiesFixture({
      workspace: {
        shared_scratch: false,
        chat_only: false,
        active: {
          id: W,
          kind: "code",
          name: "Alpha",
          policy: "ordinary",
          layout: "unknown",
          source: "created",
          aliased: false,
          root_available: true,
        },
      },
    }),
    workspaces: { ...listingFixture([{ ...alpha }]), active_id: W, chat_only: false },
  });
  const code = codeApi();
  await act(async () => {
    render(
      <App
        viki={fake.viki}
        rest={fakeRest({ sessions: [sessionRow({ session_id: CHAT, title: "Chat" })] })}
        durable={fakeDurable()}
        organization={organization()}
        shell={shell}
        {...(withProject ? { codeApi: code } : {})}
        terminals={terminals}
        terminalStreams={streams}
        {...options.app}
      />,
    );
    fake.socket.open();
  });
  await settled();
  await settled();
  return { ...fake, code };
}

/** Presses Ctrl+P on `target`; true when the page took the key (`preventDefault` was called). */
function ctrlP(target: Element = document.body, init: KeyboardEventInit = {}): boolean {
  let taken = false;
  act(() => {
    taken = !fireEvent.keyDown(target, { key: "p", code: "KeyP", ctrlKey: true, ...init });
  });
  return taken;
}

async function clickTab(id: string): Promise<void> {
  await act(async () => {
    fireEvent.click(document.getElementById(`session-tab-${id}`) as HTMLElement);
  });
  await settled();
}

const palette = () => screen.queryByRole("dialog", { name: "Find a file in Alpha" });
const aboutLine = () => document.querySelector(".file-tab-about");
const storedLayout = () => parseLayout(window.sessionStorage.getItem(PANES_STORAGE_KEY));

async function search(query: string): Promise<void> {
  vi.useFakeTimers();
  const field = within(palette() as HTMLElement).getByRole("searchbox", { name: "Find a file" });
  await act(async () => {
    fireEvent.change(field, { target: { value: query } });
    await vi.advanceTimersByTimeAsync(300);
  });
  vi.useRealTimers();
  await settled();
}

test("Ctrl+P in a chat with a project opens the palette on the project folder and takes the key", async () => {
  const { code } = await mount({ stored: chatPane() });

  expect(ctrlP()).toBe(true);
  await settled();

  expect(palette()).not.toBeNull();
  await search("a.ts");
  expect(code.search).toHaveBeenCalledWith(W, "a.ts", expect.anything());
});

test("a pick opens a kept tab and closes the palette; Esc closes it without one", async () => {
  await mount({ stored: chatPane() });

  ctrlP();
  await settled();
  await search("a.ts");
  await act(async () => {
    fireEvent.click(within(palette() as HTMLElement).getByRole("button", { name: "src/a.ts" }));
  });
  await settled();

  expect(palette()).toBeNull();
  const layout = storedLayout();
  expect(layout?.files).toEqual({ f1: { workspaceId: W, ref: "src/a.ts" } });
  expect(layout?.preview).toEqual([]);

  ctrlP();
  await settled();
  expect(palette()).not.toBeNull();
  act(() => {
    fireEvent.keyDown(document.body, { key: "Escape" });
  });
  await settled();
  expect(palette()).toBeNull();
  expect(Object.keys(storedLayout()?.files ?? {})).toEqual(["f1"]);
});

test("a pick leaves the focus on the new file tab, not on the tab that had it before", async () => {
  await mount({ stored: chatPane() });
  const chatTab = document.getElementById(`session-tab-${CHAT}`) as HTMLElement;
  chatTab.focus();
  ctrlP(chatTab);
  await settled();
  await search("a.ts");

  await act(async () => {
    fireEvent.click(within(palette() as HTMLElement).getByRole("button", { name: "src/a.ts" }));
  });
  await settled();

  expect(palette()).toBeNull();
  expect(document.getElementById("session-tab-f1")?.getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).not.toBe(chatTab);
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "src/a.ts" }));
});

/** Ctrl+P from tab f1 (the file in front, already open) and a pick of that same file. */
async function pickFrontFile(): Promise<HTMLElement> {
  const fileTab = document.getElementById("session-tab-f1") as HTMLElement;
  expect(fileTab.getAttribute("aria-selected")).toBe("true");
  fileTab.focus();
  ctrlP(fileTab);
  await settled();
  await search("a.ts");
  await act(async () => {
    fireEvent.click(within(palette() as HTMLElement).getByRole("button", { name: "src/a.ts" }));
  });
  await settled();
  expect(palette()).toBeNull();
  return fileTab;
}

/** The chat's one turn read src/a.ts, so "Files in this chat" lists it. */
async function chatRead(viki: ReturnType<typeof fakeViki>["viki"]): Promise<void> {
  const rowView: ToolRowView = {
    id: "r0",
    tool: "Read",
    row: { head: "Read", rest: "src/a.ts", tail: "" },
    done: true,
    isError: false,
    summary: "read",
    preview: "",
    artifactStart: {
      artifact_id: "r0",
      kind: "file",
      operation: "read",
      path: "src/a.ts",
      path_state: "workspace_relative",
    },
    artifactResult: {
      artifact_id: "r0",
      observation: "result",
      byte_size: 1,
      sha256: "",
      preview: "",
      truncated: false,
      source_revision: "",
      detail_ref: null,
    },
  };
  await act(async () => {
    viki.store.update(CHAT, (view) => ({
      ...view,
      turns: [
        {
          id: "t1",
          user: null,
          blocks: [{ kind: "tools", id: "r0", rows: [rowView] }],
          status: "success",
          usage: null,
          durationMs: 0,
          history: false,
        },
      ],
    }));
  });
  await settled();
}

test("a pick of the file whose kept tab is already in front leaves the focus on that tab", async () => {
  const stored = openFileTab(chatPane(), { workspaceId: W, ref: "src/a.ts" }, "keep");
  await mount({ stored: must(stored) });
  const fileTab = await pickFrontFile();

  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement).toBe(fileTab);
});

test("a pick of the file whose preview tab is already in front leaves the focus on that tab", async () => {
  // A preview is never written, so it opens from a "Files in this chat" row.
  const { viki } = await mount({ stored: chatPane() });
  await chatRead(viki);
  await act(async () => {
    fireEvent.click(document.querySelector(".digest-open[title='src/a.ts']") as HTMLElement);
  });
  await settled();
  expect(document.querySelector(".session-tab[data-preview]")).not.toBeNull();
  const fileTab = await pickFrontFile();

  expect(document.activeElement).not.toBe(document.body);
  expect(document.activeElement).toBe(fileTab);
});

test("Esc gives the focus back to the element that had it", async () => {
  await mount({ stored: chatPane() });
  const chatTab = document.getElementById(`session-tab-${CHAT}`) as HTMLElement;
  chatTab.focus();
  ctrlP(chatTab);
  await settled();
  expect(document.activeElement).not.toBe(chatTab);

  act(() => {
    fireEvent.keyDown(document.body, { key: "Escape" });
  });
  await settled();

  expect(palette()).toBeNull();
  expect(document.activeElement).toBe(chatTab);
});

test("with no project the key is left to the browser", async () => {
  await mount({ stored: chatPane(), project: false });

  expect(ctrlP()).toBe(false);
  await settled();

  expect(palette()).toBeNull();
});

test("a palette the user was taken away from stays closed on the way back", async () => {
  await mount({
    stored: openTab(must(openThread(chatPane(), THREAD)), CHAT),
  });
  ctrlP();
  await settled();
  expect(palette()).not.toBeNull();

  await clickTab("b1");
  expect(palette()).toBeNull();
  await clickTab(CHAT);
  expect(palette()).toBeNull();
});

test.each([
  ["an Outline row", ".chat-home-outline-row", "[data-turn-id]"],
  ["a run's Jump", ".run-jump", ".routing"],
])("%s brings the chat back from behind a terminal tab", async (_name, control, target) => {
  const { socket } = await mount({ stored: openTab(must(openTerminal(chatPane(), X)), CHAT) });
  const receive = (seq: number, type: string, data: object) =>
    act(() =>
      socket.receive({
        v: 2,
        generation: GENERATION,
        request_id: "",
        type,
        session_id: CHAT,
        seq,
        data,
      } as Parameters<typeof socket.receive>[0]),
    );
  receive(1, "user.message", {
    text: "Draft the plan",
    command: "",
    at: "2026-12-07T09:00:00Z",
  });
  receive(2, "subagent.started", {
    block_id: "a1",
    agent: "researcher",
    model: "",
    description: "Survey sources",
    reason: "",
  });
  await clickTab("t1");
  expect(document.querySelector("[data-turn-id]")).toBeNull();

  await act(async () => {
    fireEvent.click(document.querySelector(control) as Element);
  });
  await settled();

  expect(document.getElementById(`session-tab-${CHAT}`)?.getAttribute("aria-selected")).toBe(
    "true",
  );
  expect(document.activeElement).toBe(document.querySelector(target));
});

test("a focused terminal keeps Ctrl+P", async () => {
  await mount({ stored: chatPane() });
  const screenInput = document.createElement("textarea");
  screenInput.className = "xterm-helper-textarea";
  document.body.append(screenInput);

  expect(ctrlP(screenInput)).toBe(false);
  await settled();
  screenInput.remove();

  expect(palette()).toBeNull();
});

test("outside the chat view the key is left alone", async () => {
  await mount({ stored: chatPane() });
  act(() => {
    fireEvent.keyDown(document.body, { key: ",", ctrlKey: true });
  });
  await settled();
  expect(document.querySelector("main.conversation")).toBeNull();

  expect(ctrlP()).toBe(false);

  expect(palette()).toBeNull();
});

test("with a thread tab in front the key is left alone", async () => {
  // The chat is selected first (it is in front at mount), then the thread comes to the front.
  await mount({ stored: openTab(must(openThread(chatPane(), THREAD)), CHAT) });
  await clickTab("b1");
  expect(document.getElementById("session-tab-b1")?.getAttribute("aria-selected")).toBe("true");

  expect(ctrlP()).toBe(false);

  expect(palette()).toBeNull();
});

test("Alt or Shift with Ctrl+P is not the finder", async () => {
  await mount({ stored: chatPane() });

  expect(ctrlP(document.body, { shiftKey: true })).toBe(false);
  expect(ctrlP(document.body, { altKey: true })).toBe(false);

  expect(palette()).toBeNull();
});

test("About names the chat while a file tab is in front, and a terminal tab too", async () => {
  // The chat is in front at mount, so the restore selects it; a tab then comes to the front.
  await mount({
    stored: openTab(
      must(
        openTerminal(must(openFileTab(chatPane(), { workspaceId: W, ref: "src/a.ts" }, "keep")), X),
      ),
      CHAT,
    ),
  });
  expect(aboutLine()).toBeNull();
  await clickTab("f1");
  expect(aboutLine()?.textContent).toBe("AboutChat");
  await clickTab(CHAT);
  expect(aboutLine()).toBeNull();

  await clickTab("t1");
  expect(aboutLine()?.textContent).toBe("AboutChat");
});

test("About is absent with the chat or a thread in front", async () => {
  await mount({ stored: chatPane() });
  expect(aboutLine()).toBeNull();
  cleanup();
  window.sessionStorage.clear();

  await mount({ stored: openTab(must(openThread(chatPane(), THREAD)), CHAT) });
  await clickTab("b1");
  expect(aboutLine()).toBeNull();
});
