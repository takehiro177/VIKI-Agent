/**
 * The ways into a terminal tab that App draws: the New menu beside New session and its
 * Alt+Shift+N, a refused start's banner, Ctrl+K, Live now's terminal rows, the app's chords from a
 * focused terminal, and the chat Live now counts as seen while a terminal tab covers it. Open in
 * terminal on a chat is pinned in shell/interfaceCompletion.unit.test.tsx. The terminals client is
 * a fake whose list and start replies arrive when the test sends them; `TerminalScreens` records
 * which terminal took the keyboard (terminalPanes.unit.test.tsx pins the screen itself).
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import {
  type FakeSocket,
  fakeRest,
  fakeViki,
  GENERATION,
  sessionRow,
} from "../../accept/m3b/fakes";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { CodeApi } from "../../clients/code/codeApi";
import { type RootsApi, RootsApiError } from "../../clients/code/rootsApi";
import type { ConversationSearchApi } from "../../clients/conversations/conversationSearchApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import type { ProfileApi } from "../../clients/profiles/profileApi";
import { t, tf } from "../../i18n/t";
import type { Envelope, EventMap, ModelOption } from "../../protocol";
import { parseLayout, serializeLayout } from "../../state/paneFormat";
import {
  focusedGroup,
  focusGroup,
  moveTab,
  openTab,
  openTerminal,
  type PaneLayout,
  singlePane,
} from "../../state/panes";
import { resetRoots } from "../../state/sessionRoots";
import type { AgentRow, TerminalRow } from "../../state/terminalProtocol";
import type { TerminalStreams } from "../../state/terminalStreams";
import type {
  StartTerminalArgs,
  StartTerminalResult,
  Terminals,
  TerminalsSnapshot,
} from "../../state/terminals";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import type { VaultApi } from "../../state/vaultApi";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import * as HandsFreeModule from "../../voice/useHandsFree";
import { fakePullsApi } from "../projects/testProjects";

const focused = vi.hoisted(() => [] as string[]);

vi.mock("../../components/Terminals/TerminalScreens", () => ({
  TerminalScreens: class {
    mount(): void {}
    unmount(): void {}
    focus(id: string): void {
      focused.push(id);
    }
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
  resetRoots();
  focused.length = 0;
});

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  window.localStorage.clear();
  resetRoots();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CODE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const WORKTREE = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
const X = "11111111-1111-4111-8111-111111111111";
const Y = "22222222-2222-4222-8222-222222222222";
const MODELS: ModelOption[] = [{ value: "sonnet", label: "Sonnet", description: "" }];
const CODEX: AgentRow = {
  id: "codex",
  label: "Codex",
  url: "https://example.com/get-codex",
  installed: true,
};
const GEMINI: AgentRow = {
  id: "gemini",
  label: "Gemini",
  url: "https://example.com/get-gemini",
  installed: false,
};

function row(id: string, overrides: Partial<TerminalRow> = {}): TerminalRow {
  return {
    terminal_id: id,
    workspace_id: CODE,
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

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

/** A client whose list and start replies arrive only when the test sends them. */
function fakeTerminals(options: { supported?: boolean; agents?: AgentRow[] } = {}) {
  let snapshot: TerminalsSnapshot = {
    ready: false,
    supported: options.supported ?? true,
    windowsBuild: null,
    rows: [],
  };
  const listeners = new Set<() => void>();
  const starts: StartTerminalArgs[] = [];
  const closes: string[] = [];
  let answer: ((result: StartTerminalResult) => void) | null = null;
  const terminals: Terminals = {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    agents: async () => options.agents ?? [],
    start(args) {
      starts.push(args);
      return new Promise((resolve) => {
        answer = resolve;
      });
    },
    close(terminalId) {
      closes.push(terminalId);
      return true;
    },
  };
  return {
    terminals,
    starts,
    closes,
    list(rows: readonly TerminalRow[]): void {
      act(() => {
        snapshot = { ...snapshot, ready: true, rows };
        for (const listener of [...listeners]) listener();
      });
    },
    async reply(result: StartTerminalResult): Promise<void> {
      await act(async () => {
        answer?.(result);
        answer = null;
      });
      await settled();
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

/** "Code lab", a trusted code folder, unless `folders` says otherwise. */
function shellWith(folders: WorkspaceJson[], active = codeLab()) {
  return fakeShellApi({
    capabilities: capabilitiesFixture({
      workspace: {
        active: {
          id: active.workspace_id,
          kind: active.kind,
          name: active.name,
          policy: active.policy,
          layout: "unknown",
          source: "created",
          aliased: false,
          root_available: true,
        },
        chat_only: false,
        shared_scratch: false,
      },
    }),
    settings: settingsFixture({ "onboarding.completed": true }),
    workspaces: { ...listingFixture(folders), active_id: active.workspace_id, chat_only: false },
  });
}

const codeLab = () => workspaceFixture({ workspace_id: CODE, kind: "code", name: "Code lab" });

function roots(): RootsApi {
  const refused = async () => {
    throw new RootsApiError("unavailable");
  };
  return {
    roots: async () => ({
      roots: [{ session_id: A, workspace_id: CODE, worktree_id: WORKTREE }],
      truncated: false,
    }),
    worktrees: async () => ({
      worktrees: [
        {
          worktree_id: WORKTREE,
          workspace_id: CODE,
          state: "ready",
          branch: "synthetic",
          base_oid: "a".repeat(40),
          path: "<workspace>/worktree",
          created_at: "",
          updated_at: "",
        },
      ],
      truncated: false,
    }),
    record: vi.fn(),
    create: vi.fn(),
    remove: vi.fn(),
    archives: vi.fn(refused),
    cleanup: vi.fn(refused),
    restore: vi.fn(refused),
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

/** Alpha's tab, or `layout`, restored and Alpha selected; the window has tabs unless `tabs` is false. */
async function mount(
  terminals: Terminals | undefined,
  options: {
    folders?: WorkspaceJson[];
    tabs?: boolean;
    props?: Partial<AppProps>;
    layout?: PaneLayout;
  } = {},
) {
  const layout = options.layout ?? openTab(singlePane(), A);
  window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(layout));
  const { viki, socket } = fakeViki();
  const view = render(
    <App
      viki={viki}
      rest={fakeRest({ sessions: [sessionRow({ session_id: A, title: "Alpha" })] })}
      durable={fakeDurable()}
      {...(options.tabs === false ? {} : { organization: organization() })}
      shell={shellWith(options.folders ?? [codeLab()])}
      rootsApi={roots()}
      {...(terminals ? { terminals, terminalStreams: streams } : {})}
      {...options.props}
    />,
  );
  act(() => socket.open());
  await settled();
  return { ...view, socket };
}

function stored(): PaneLayout {
  const l = parseLayout(window.sessionStorage.getItem(PANES_STORAGE_KEY));
  if (!l) throw new Error("no layout in viki.panes");
  return l;
}

const trigger = () => screen.queryByRole("button", { name: "New terminal" });

async function openMenu(): Promise<HTMLElement> {
  const button = trigger();
  if (!button) throw new Error("no New menu");
  await act(async () => {
    fireEvent.pointerDown(button, { button: 0, ctrlKey: false });
  });
  await settled();
  return screen.getByRole("menu");
}

async function choose(menu: HTMLElement, name: string): Promise<void> {
  await act(async () => {
    fireEvent.click(within(menu).getByRole("menuitem", { name }));
  });
  await settled();
}

const items = (menu: HTMLElement) =>
  within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.textContent);

const liveRow = (key: string) => document.querySelector<HTMLElement>(`[data-live-key="${key}"]`);

async function openLiveRow(key: string): Promise<void> {
  const found = liveRow(key);
  if (!found) throw new Error(`no Live now row ${key}`);
  await act(async () => {
    fireEvent.click(found.querySelector(".live-now-open") as Element);
  });
  await settled();
}

/** The chats this window started fresh: every session.open but the restored Alpha's. */
const newChats = (socket: FakeSocket) =>
  socket.sent.filter((frame) => frame.type === "session.open" && frame.session_id !== A).length;

async function key(target: Element, init: KeyboardEventInit): Promise<boolean> {
  let notPrevented = true;
  await act(async () => {
    notPrevented = fireEvent.keyDown(target, init);
  });
  await settled();
  return notPrevented;
}

test("AC1: the New menu lists Shell, the installed agents, More agents and Run in; a start opens its tab active and focuses its screen once it mounts", async () => {
  const fake = fakeTerminals({ agents: [GEMINI, CODEX] });
  await mount(fake.terminals);
  fake.list([]);
  await settled();

  const menu = await openMenu();
  expect(items(menu)).toEqual([
    "Shell",
    "Codex",
    "More agents",
    tf("terminals.run_in", { place: "Code lab · synthetic" }),
  ]);
  await choose(menu, "Shell");

  expect(fake.starts).toEqual([
    { workspaceId: CODE, worktreeId: WORKTREE, agent: "shell", cols: 120, rows: 30 },
  ]);
  const status = screen.getByText(
    tf("terminals.starting_in", { program: "Shell", place: "Code lab · synthetic" }),
  );
  expect(status.getAttribute("role")).toBe("status");

  // The reply beats the list: the tab opens at once, and its screen takes the keyboard when the
  // list names the terminal and the screen mounts.
  await fake.reply({ terminalId: X });
  expect(screen.queryByText(/^Starting Shell in/)).toBeNull();
  expect(stored().terminals).toEqual({ t1: X });
  expect(focusedGroup(stored()).active).toBe("t1");
  expect(focused).toEqual([]);
  fake.list([row(X)]);
  await settled();
  expect(focused).toEqual([X]);
  expect(JSON.parse(window.sessionStorage.getItem("viki.terminal.last") ?? "null")).toEqual({
    workspaceId: CODE,
    worktreeId: WORKTREE,
    program: "shell",
  });

  // The list first, then the reply: the screen mounts with the tab and takes the keyboard.
  await choose(await openMenu(), "Codex");
  expect(fake.starts.at(-1)?.agent).toBe("codex");
  fake.list([row(X), row(Y, { agent: "codex", label: "Codex" })]);
  await fake.reply({ terminalId: Y });
  expect(focusedGroup(stored()).active).toBe("t2");
  expect(focused).toEqual([X, Y]);
});

test("the active protected vault launches Copilot without any project and captions the tab", async () => {
  const fake = fakeTerminals({
    agents: [{ ...CODEX, id: "copilot", label: "GitHub Copilot CLI" }],
  });
  const vault = workspaceFixture({ name: "VIKI", policy: "protected" });
  const shell = shellWith([vault], vault);
  await mount(fake.terminals, {
    props: {
      shell,
      rootsApi: { ...roots(), roots: async () => ({ roots: [], truncated: false }) },
    },
  });
  fake.list([]);
  await settled();
  const menu = await openMenu();
  expect(items(menu)).toContain("Run in: VIKI");
  await choose(menu, "GitHub Copilot CLI");
  expect(fake.starts).toEqual([
    { workspaceId: vault.workspace_id, worktreeId: null, agent: "copilot", cols: 120, rows: 30 },
  ]);
  expect(screen.getByText("Starting GitHub Copilot CLI in VIKI\u2026")).toBeTruthy();
  await fake.reply({ terminalId: X });
  fake.list([
    row(X, { workspace_id: vault.workspace_id, agent: "copilot", label: "GitHub Copilot CLI" }),
  ]);
  await settled();
  expect(stored().terminals).toEqual({ t1: X });
  expect(document.body.textContent).not.toContain("Unknown folder");
});

function pendingVault(): VaultApi {
  const pending = () => new Promise<never>(() => {});
  return {
    entries: pending,
    note: pending,
    backlinks: pending,
    history: pending,
    bookmarks: async () => ({ bookmarks: [] }),
    addBookmark: pending,
    removeBookmark: pending,
    createNote: pending,
    saveNote: pending,
    recovery: async () => [],
  };
}

function pendingCode(): CodeApi {
  const pending = () => new Promise<never>(() => {});
  return {
    tree: vi.fn(pending),
    file: vi.fn(pending),
    search: vi.fn(pending),
    changes: vi.fn(pending),
    diff: vi.fn(pending),
    save: vi.fn(pending),
  };
}

const OTHER = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const FEATURE = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
const other = workspaceFixture({ workspace_id: OTHER, kind: "code", name: "Other" });
const vault = workspaceFixture({ name: "VIKI", policy: "protected" });

async function workWindow(folder = other) {
  const fake = fakeTerminals({ agents: [CODEX] });
  const pending = () => new Promise<never>(() => {});
  const review = vi.fn(pending);
  const { api: pullsApi } = fakePullsApi(FEATURE, null);
  const rootsApi = roots();
  const { worktrees } = await rootsApi.worktrees();
  if (!worktrees[0]) throw new Error("missing Alpha worktree");
  const feature = { ...worktrees[0], workspace_id: OTHER, worktree_id: FEATURE, branch: "feature" };
  await mount(fake.terminals, {
    props: {
      shell: shellWith([codeLab(), folder], folder.kind === "vault" ? folder : codeLab()),
      codeApi: pendingCode(),
      rootsApi: {
        ...rootsApi,
        worktrees: async () => ({ worktrees: [...worktrees, feature], truncated: false }),
      },
      reviewApi: {
        review,
        view: pending,
        commit: pending,
        integrate: pending,
        push: pending,
        check: pending,
      },
      pullsApi,
    },
  });
  fake.list([]);
  await settled();
  return { fake, review, ...pullsApi };
}

async function showWork() {
  if (!screen.queryByRole("tablist", { name: "Right sidebar" })) {
    await goTo(/^VIKI panel$/);
  }
  fireEvent.click(screen.getByRole("tab", { name: /^Work/ }));
  await settled();
}

test("Work and Run in follow the focused Codex worktree over Alpha", async () => {
  const { fake, review, project, status } = await workWindow();
  fake.list([
    row(X, { workspace_id: OTHER, worktree_id: FEATURE, agent: "codex", label: "Codex" }),
  ]);
  await openLiveRow(`terminal:${X}`);
  expect(items(await openMenu())).toContain("Run in: Other \u00b7 feature");
  await key(document.activeElement as Element, { key: "Escape", code: "Escape" });
  await showWork();
  expect(review).toHaveBeenCalledExactlyOnceWith(OTHER, FEATURE, expect.any(AbortSignal), {
    range: "base",
  });
  expect(project).toHaveBeenCalledExactlyOnceWith(OTHER, expect.any(AbortSignal));
  expect(status).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("tab", { name: "Home" }));
  await settled();
  expect(document.querySelector(".file-tab-about-title")?.textContent).toBe("Alpha");
});

test("Work waits for the start reply's terminal row, then reads its main checkout", async () => {
  const { fake, review, project, status } = await workWindow();
  await choose(await openMenu(), "Codex");
  await fake.reply({ terminalId: X });
  await showWork();
  expect(review).not.toHaveBeenCalled();
  expect(project).not.toHaveBeenCalled();
  expect(status).not.toHaveBeenCalled();
  const menu = within(await openMenu());
  expect(menu.getByRole("status").textContent).toBe(t("terminals.starting"));
  expect(menu.queryByRole("menuitem")).toBeNull();
  fake.list([row(X, { workspace_id: OTHER, agent: "codex", label: "Codex" })]);
  await settled();
  expect(menu.getByRole("menuitem", { name: "Run in: Other" })).toBeTruthy();
  expect(document.activeElement).toBe(menu.getByRole("menuitem", { name: "Codex" }));
  expect(review).toHaveBeenCalledExactlyOnceWith(OTHER, null, expect.any(AbortSignal));
  expect(status).toHaveBeenCalledExactlyOnceWith(OTHER, null, expect.any(AbortSignal));
  expect(project).not.toHaveBeenCalled();
});

test.each([
  ["another project's worktree", other, WORKTREE],
  ["a missing worktree", other, Y],
  ["an untrusted project", { ...other, policy: "existing_readonly" }, null],
  ["the active vault", vault, null],
] as const)(
  "Work does not fall back to Alpha or main for a terminal in %s",
  async (_, folder, worktree_id) => {
    const { fake, review, project, status } = await workWindow(folder);
    fake.list([
      row(X, { workspace_id: folder.workspace_id, worktree_id, agent: "codex", label: "Codex" }),
    ]);
    await openLiveRow(`terminal:${X}`);
    await showWork();
    expect(review).not.toHaveBeenCalled();
    expect(project).not.toHaveBeenCalled();
    expect(status).not.toHaveBeenCalled();
  },
);

test("AC2: with no trusted project the menu shows the note and Open Projects, and nothing starts", async () => {
  const fake = fakeTerminals();
  const codeApi = pendingCode();
  await mount(fake.terminals, { folders: [], props: { codeApi } });
  fake.list([]);
  await settled();

  const menu = await openMenu();
  expect(within(menu).getByText(t("terminals.no_folders"))).toBeTruthy();
  expect(items(menu)).toEqual(["Open Projects"]);
  await choose(menu, "Open Projects");
  expect(fake.starts).toEqual([]);
  expect(screen.queryByRole("menu")).toBeNull();
  expect(screen.getByRole("heading", { name: "Projects", level: 1 })).toBeTruthy();
});

test("the New menu is drawn only with a ready, supported terminals client and tabs", async () => {
  const unsupported = fakeTerminals({ supported: false });
  const first = await mount(unsupported.terminals);
  unsupported.list([]);
  await settled();
  expect(trigger()).toBeNull();
  // Its shortcut does nothing then, and starts no chat either.
  await key(document.body, { key: "N", code: "KeyN", altKey: true, shiftKey: true });
  expect(screen.queryByRole("menu")).toBeNull();
  expect(newChats(first.socket)).toBe(0);
  cleanup();

  const notReady = fakeTerminals();
  await mount(notReady.terminals);
  expect(trigger()).toBeNull();
  cleanup();

  const noTabs = fakeTerminals();
  await mount(noTabs.terminals, { tabs: false });
  noTabs.list([]);
  await settled();
  expect(trigger()).toBeNull();
  cleanup();

  await mount(undefined);
  expect(trigger()).toBeNull();
});

test("AC8: a terminal_limit refusal shows the cap sentence in a dismissible banner and opens nothing", async () => {
  const fake = fakeTerminals();
  await mount(fake.terminals);
  fake.list([]);
  await settled();

  await choose(await openMenu(), "Shell");
  await fake.reply({ code: "terminal_limit" });

  const alert = screen.getByText(t("terminals.refusal.terminal_limit"));
  expect(alert.getAttribute("role")).toBe("alert");
  expect(stored().terminals).toEqual({});
  await act(async () => {
    fireEvent.click(
      within(alert.parentElement as HTMLElement).getByRole("button", { name: "Dismiss" }),
    );
  });
  expect(screen.queryByText(t("terminals.refusal.terminal_limit"))).toBeNull();
});

test("Alt+Shift+N opens the New menu on the last program, and only Alt+N starts a chat", async () => {
  window.sessionStorage.setItem(
    "viki.terminal.last",
    JSON.stringify({ workspaceId: CODE, worktreeId: null, program: "codex" }),
  );
  const fake = fakeTerminals({ agents: [CODEX] });
  const { socket } = await mount(fake.terminals);
  fake.list([]);
  await settled();

  await key(document.body, { key: "N", code: "KeyN", altKey: true, shiftKey: true });
  expect(screen.getByRole("menu")).toBeTruthy();
  expect(document.activeElement?.textContent).toBe("Codex");
  expect(newChats(socket)).toBe(0);
  await key(document.activeElement as Element, { key: "Escape", code: "Escape" });
  expect(screen.queryByRole("menu")).toBeNull();

  await key(document.body, { key: "n", code: "KeyN", altKey: true });
  expect(newChats(socket)).toBe(1);
  expect(screen.queryByRole("menu")).toBeNull();
});

test("AC10: from a focused terminal the app's chords reach the app, and Escape and Ctrl+\\ stay with it", async () => {
  const fake = fakeTerminals();
  await mount(fake.terminals);
  fake.list([row(X)]);
  await settled();
  await openLiveRow(`terminal:${X}`);
  expect(focusedGroup(stored()).tabs).toEqual([A, "t1"]);

  const textarea = document.createElement("textarea");
  textarea.className = "xterm-helper-textarea";
  document.body.append(textarea);
  textarea.focus();

  expect(await key(textarea, { key: "1", code: "Digit1", altKey: true })).toBe(false);
  expect(focusedGroup(stored()).active).toBe(A);
  expect(await key(textarea, { key: "2", code: "Digit2", altKey: true })).toBe(false);
  expect(focusedGroup(stored()).active).toBe("t1");

  expect(await key(textarea, { key: "Escape", code: "Escape" })).toBe(true);
  expect(await key(textarea, { key: "\\", code: "Backslash", ctrlKey: true })).toBe(true);
  expect(stored().root.kind).toBe("group");

  await key(textarea, { key: "w", code: "KeyW", altKey: true });
  expect(stored().terminals).toEqual({});
  expect(fake.closes).toEqual([]);

  await key(textarea, { key: "k", code: "KeyK", ctrlKey: true });
  expect(screen.getByPlaceholderText("Search sessions")).toBeTruthy();
  textarea.remove();
});

test("AC9: Ctrl+K lists a terminal by part of its folder under Terminals, and Enter opens its tab", async () => {
  const fake = fakeTerminals();
  await mount(fake.terminals);
  fake.list([row(X, { title: "build watch" })]);
  await settled();

  await key(document.body, { key: "k", code: "KeyK", ctrlKey: true });
  const input = screen.getByPlaceholderText("Search sessions");
  await act(async () => {
    fireEvent.change(input, { target: { value: "code l" } });
  });
  const hits = screen.getByRole("list", { name: t("terminals.title") });
  expect(within(hits).getByText("build watch")).toBeTruthy();
  await key(input, { key: "ArrowDown" });
  await key(input, { key: "Enter" });

  expect(screen.queryByPlaceholderText("Search sessions")).toBeNull();
  expect(stored().terminals).toEqual({ t1: X });
  expect(focusedGroup(stored()).active).toBe("t1");
  expect(focused).toEqual([X]);
});

test("Live now: a terminal's row has its state and line, counts when it failed, opens its tab from another page, ends it, and outlives its tab", async () => {
  const fake = fakeTerminals();
  await mount(fake.terminals, { props: { profileApi: profileApi() } });
  fake.list([
    row(X, { activity: "working" }),
    row(Y, { title: "tests", ended: true, exit_code: 2 }),
  ]);
  await settled();

  const working = liveRow(`terminal:${X}`);
  expect(working?.getAttribute("data-kind")).toBe("terminal");
  expect(working?.getAttribute("data-state")).toBe("working");
  expect(working?.querySelector(".live-now-open")?.getAttribute("title")).toBe(
    `Code lab · ${t("terminals.line.working")}`,
  );
  expect(liveRow(`terminal:${Y}`)?.getAttribute("data-state")).toBe("failed");
  expect([...document.querySelectorAll(".live-now-head")].map((head) => head.textContent)).toEqual([
    "Needs you 1",
    "Working 1",
  ]);

  // From another page, the row shows its tab in the chat.
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /^Agents/ }));
  });
  await settled();
  await openLiveRow(`terminal:${X}`);
  expect(focusedGroup(stored()).active).toBe("t1");
  expect(stored().terminals).toEqual({ t1: X });
  expect(liveRow(`terminal:${X}`)?.getAttribute("data-selected")).toBe("true");

  // Its menu ends the terminal and has no Stop.
  await act(async () => {
    fireEvent.pointerDown(
      within(liveRow(`terminal:${X}`) as HTMLElement).getByRole("button", {
        name: tf("live_now.actions_label", { title: "PowerShell" }),
      }),
      { button: 0, ctrlKey: false },
    );
  });
  const menu = screen.getByRole("menu");
  expect(items(menu)).toEqual([t("terminals.end")]);
  await choose(menu, t("terminals.end"));
  expect(fake.closes).toEqual([X]);

  // Closing the tab alone keeps the row.
  await key(document.body, { key: "w", code: "KeyW", altKey: true });
  expect(stored().terminals).toEqual({});
  expect(liveRow(`terminal:${X}`)).not.toBeNull();
  expect(liveRow(`terminal:${X}`)?.getAttribute("data-selected")).toBeNull();
});

/** The clients that let the chat's tools list one saved copy. */
function savedCopy(): Partial<AppProps> {
  return {
    archives: {
      list: async () => [
        { archive_id: "a1", created_at: "2026-10-20T00:00:00.000Z", byte_size: 1024 },
      ],
      get: async () => ({
        formatVersion: 1,
        kind: "viki-conversation-archive",
        readOnly: true,
        session: { sessionId: "saved-session", title: "Saved copy" },
        turns: [],
      }),
      save: async () => {},
      remove: async () => {},
    },
    assets: { upload: vi.fn(), read: vi.fn() },
  };
}
async function openSavedCopy(): Promise<void> {
  await act(async () => {
    fireEvent.click(document.querySelector(".archive-tools li button") as Element);
  });
  await settled();
  expect(screen.getByRole("button", { name: "Back to chat" })).toBeTruthy();
}
const backToChat = () => screen.queryByRole("button", { name: "Back to chat" });
const screenOf = (tab: string) => document.querySelector(`[data-terminal-tab="${tab}"]`);

test("a terminal's Live now row pressed while a saved copy is open shows the terminal, its tab new or already in front", async () => {
  const fake = fakeTerminals();
  await mount(fake.terminals, { props: savedCopy() });
  fake.list([row(X)]);
  await settled();

  for (const times of [1, 2]) {
    await openSavedCopy();
    expect(screenOf("t1")).toBeNull();
    await openLiveRow(`terminal:${X}`);
    expect(backToChat()).toBeNull();
    expect(screenOf("t1")).toBeTruthy();
    expect(focused).toHaveLength(times);
  }
});

test("Ctrl+2 to a terminal's pane while a saved copy is open shows that terminal", async () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  const both = openTerminal(openTab(singlePane(), A), X);
  if (!both) throw new Error("no room for the terminal");
  const layout = focusGroup(moveTab(both, "t1", { group: "g1", zone: "right" }), "g1");
  const fake = fakeTerminals();
  await mount(fake.terminals, { props: savedCopy(), layout });
  fake.list([row(X)]);
  await settled();
  await openSavedCopy();

  await key(document.body, { key: "2", code: "Digit2", ctrlKey: true });

  expect(backToChat()).toBeNull();
  expect(focusedGroup(stored()).active).toBe("t1");
  expect(screenOf("t1")).toBeTruthy();
});

function frame<K extends keyof EventMap>(seq: number, type: K, data: EventMap[K]): Envelope {
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type,
    session_id: A,
    seq,
    data,
  } as Envelope;
}

test("a reply that finishes while a terminal tab covers its chat shows as Done until the chat is shown", async () => {
  const fake = fakeTerminals();
  const { socket } = await mount(fake.terminals);
  fake.list([row(X)]);
  await settled();
  act(() => {
    socket.receive(
      frame(1, "session.started", {
        model: "sonnet",
        mode: "auto",
        effort: "low",
        commands: [],
        agents: [],
        models: MODELS,
        cli_version: "2.1.259",
        resumed: true,
      }),
    );
    for (const seq of [1, 2])
      socket.receive({
        v: 2,
        generation: GENERATION,
        request_id: "",
        type: "vault.sessions",
        session_id: "",
        seq,
        data: { others: [], live: [A] },
      });
  });
  await settled();
  // Alpha is on screen; the terminal's tab then covers it.
  await openLiveRow(`terminal:${X}`);
  expect(focusedGroup(stored()).active).toBe("t1");

  act(() => {
    socket.receive(
      frame(2, "user.message", { text: "go", command: "", at: new Date().toISOString() }),
    );
    socket.receive(frame(3, "text.done", { block_id: "d3", text: "All tests pass." }));
    socket.receive(
      frame(4, "turn.done", {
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
    );
  });
  await settled();
  expect(liveRow(`session:${A}`)?.getAttribute("data-state")).toBe("done");

  // Alpha's own tab again: seen, it holds its place as Ready.
  await key(document.body, { key: "1", code: "Digit1", altKey: true });
  expect(focusedGroup(stored()).active).toBe(A);
  expect(liveRow(`session:${A}`)?.getAttribute("data-state")).toBe("ready");
});

const pageButton = (name: RegExp) => screen.getByRole("button", { name });

async function goTo(name: RegExp): Promise<void> {
  await act(async () => {
    fireEvent.click(pageButton(name));
  });
  await settled();
}

test("a start's late reply after the user moved to another page opens the tab in the layout and leaves the page and the keyboard alone", async () => {
  const fake = fakeTerminals();
  await mount(fake.terminals, { props: { profileApi: profileApi() } });
  fake.list([]);
  await settled();

  await choose(await openMenu(), "Shell");
  await goTo(/^Agents/);
  expect(pageButton(/^Agents/).getAttribute("aria-current")).toBe("page");

  await fake.reply({ terminalId: X });

  expect(pageButton(/^Agents/).getAttribute("aria-current")).toBe("page");
  expect(stored().terminals).toEqual({ t1: X });
  fake.list([row(X)]);
  await settled();
  expect(focused).toEqual([]);

  await goTo(/^Chat/);
  expect(pageButton(/^Chat/).getAttribute("aria-current")).toBe("page");
  expect(focusedGroup(stored()).active).toBe("t1");
});

test("a start asked from another page and answered while that page is still shown goes to Chat and shows the tab", async () => {
  const fake = fakeTerminals();
  await mount(fake.terminals, { props: { profileApi: profileApi() } });
  fake.list([]);
  await settled();

  await goTo(/^Agents/);
  await choose(await openMenu(), "Shell");
  await fake.reply({ terminalId: X });

  expect(pageButton(/^Chat/).getAttribute("aria-current")).toBe("page");
  expect(focusedGroup(stored()).active).toBe("t1");
  fake.list([row(X)]);
  await settled();
  expect(focused).toEqual([X]);
});

/** A 400px window: both rails are drawers. */
function narrowWindow(): void {
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: 400 >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
}

test("in a narrow window a started terminal closes the open drawer and its tab is shown and focused; a refused start leaves the drawer", async () => {
  narrowWindow();
  const fake = fakeTerminals();
  await mount(fake.terminals);
  fake.list([]);
  await settled();

  fireEvent.click(screen.getByRole("button", { name: "Sessions and agents" }));
  expect(screen.getByRole("dialog", { name: "Sessions and agents" })).toBeTruthy();
  await choose(await openMenu(), "Shell");
  await fake.reply({ code: "terminal_limit" });
  expect(screen.getByText(t("terminals.refusal.terminal_limit"))).toBeTruthy();
  expect(screen.getByRole("dialog", { name: "Sessions and agents" })).toBeTruthy();

  await choose(await openMenu(), "Shell");
  await fake.reply({ terminalId: X });

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(focusedGroup(stored()).active).toBe("t1");
  fake.list([row(X)]);
  await settled();
  expect(focused).toEqual([X]);
});

test("in a narrow window a Live now terminal row closes the open drawer and shows the tab", async () => {
  narrowWindow();
  const fake = fakeTerminals();
  await mount(fake.terminals);
  fake.list([row(X)]);
  await settled();

  fireEvent.click(screen.getByRole("button", { name: "Sessions and agents" }));
  expect(screen.getByRole("dialog", { name: "Sessions and agents" })).toBeTruthy();
  await openLiveRow(`terminal:${X}`);

  expect(screen.queryByRole("dialog")).toBeNull();
  expect(focusedGroup(stored()).active).toBe("t1");
  expect(focused).toEqual([X]);
});

/** The window on its vault's Vault page, narrow, with the sidebar drawer open over it. */
async function drawerOverVault(terminals: Terminals, folders: WorkspaceJson[], active = vault) {
  narrowWindow();
  await mount(terminals, {
    props: { shell: shellWith(folders, active), vaultApi: pendingVault(), codeApi: pendingCode() },
  });
  const drawer = () => goTo(/^Sessions and agents/);
  await drawer();
  await goTo(/^Vault/);
  expect(screen.getByRole("region", { name: "Vault browser" })).toBeTruthy();
  await drawer();
}

const vaultGone = () => expect(screen.queryByRole("region", { name: "Vault browser" })).toBeNull();

test("from the drawer over the Vault page, a Live now terminal row and a started terminal open their tabs", async () => {
  const fake = fakeTerminals();
  await drawerOverVault(fake.terminals, [vault, codeLab()]);
  fake.list([row(X)]);
  await openLiveRow(`terminal:${X}`);
  vaultGone();
  expect(focusedGroup(stored()).active).toBe("t1");

  await goTo(/^Sessions and agents/);
  await goTo(/^Vault/);
  await goTo(/^Sessions and agents/);
  await choose(await openMenu(), "Shell");
  await fake.reply({ terminalId: Y });
  vaultGone();
  expect(focusedGroup(stored()).active).toBe("t2");
});

test("from the drawer over the Vault page, the New menu's Open Projects opens Projects", async () => {
  const fake = fakeTerminals();
  const readOnly = { ...vault, policy: "existing_readonly" as const };
  await drawerOverVault(fake.terminals, [readOnly], readOnly);
  fake.list([]);
  await choose(await openMenu(), "Open Projects");
  vaultGone();
  expect(screen.getByRole("heading", { name: "Projects", level: 1 })).toBeTruthy();
});

test("a Ctrl+K terminal chosen over the Vault page opens its tab", async () => {
  const fake = fakeTerminals();
  await mount(fake.terminals, {
    props: { shell: shellWith([vault, codeLab()], vault), vaultApi: pendingVault() },
  });
  fake.list([row(X)]);
  await goTo(/^Vault/);
  await key(document.body, { key: "k", ctrlKey: true });
  const palette = within(screen.getByRole("dialog", { name: "Search sessions" }));
  await act(async () => {
    fireEvent.change(palette.getByRole("textbox"), { target: { value: "power" } });
  });
  await act(async () => {
    fireEvent.click(palette.getByText("PowerShell"));
  });
  await settled();
  vaultGone();
  expect(focusedGroup(stored()).active).toBe("t1");
  expect(focused).toEqual([X]);
});

test("a refused start says why on a page other than Chat, and once only", async () => {
  const fake = fakeTerminals();
  await mount(fake.terminals, { props: { profileApi: profileApi() } });
  fake.list([]);
  await settled();
  await goTo(/^Agents/);
  await choose(await openMenu(), "Shell");
  await fake.reply({ code: "terminal_limit" });
  const refusals = () => screen.queryAllByText(t("terminals.refusal.terminal_limit"));
  expect(refusals()).toHaveLength(1);
  await goTo(/^Chat/);
  expect(refusals()).toHaveLength(1);
  fireEvent.click(
    within(refusals()[0]?.parentElement as HTMLElement).getByRole("button", { name: "Dismiss" }),
  );
  await goTo(/^Agents/);
  expect(refusals()).toEqual([]);
});

test("text typed on the landing keeps its Draft tab when a terminal covered it before a chat opened", async () => {
  const fake = fakeTerminals();
  await mount(fake.terminals);
  fake.list([row(X)]);
  const click = async (element: Element | null) => {
    await act(async () => {
      fireEvent.click(element as Element);
    });
    await settled();
  };
  const openAlpha = () => click(document.querySelector(`.sess[data-session-id="${A}"]`));
  const drafts = () => screen.queryAllByRole("tab", { name: /^Draft/ });
  const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });

  await click(document.querySelector(".session-tab-close"));
  fireEvent.change(box(), { target: { value: "half written message" } });
  await openLiveRow(`terminal:${X}`);
  await openAlpha();
  expect(drafts()).toHaveLength(1);

  // The same message, covered again, still has the one tab.
  await click(drafts()[0] ?? null);
  expect(box().value).toBe("half written message");
  await openLiveRow(`terminal:${X}`);
  await openAlpha();
  expect(drafts()).toHaveLength(1);
});

test("a terminal in front of the chat ends hands-free; the chat's or a draft's own tab does not", async () => {
  const shown = vi.spyOn(HandsFreeModule, "useHandsFree");
  // The launcher's own loop has no `sessionKey` of a chat's box.
  const chatShown = () =>
    shown.mock.calls.findLast(([options]) => options.sessionKey?.startsWith("single:"))?.[0]
      .chatShown;
  const fake = fakeTerminals();
  await mount(fake.terminals);
  fake.list([row(X)]);
  const click = async (element: Element | null) => {
    await act(async () => {
      fireEvent.click(element as Element);
    });
    await settled();
  };
  expect(chatShown()).toBe(true);
  await click(document.querySelector(".session-tab-close"));
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "x" } });
  await openLiveRow(`terminal:${X}`);
  expect(chatShown()).toBe(false);
  await click(document.querySelector(`.sess[data-session-id="${A}"]`));
  expect(chatShown()).toBe(true);
  await click(screen.getByRole("tab", { name: /^Draft/ }));
  expect(chatShown()).toBe(true);
  shown.mockRestore();
});

test("a found reply, pressed while a terminal tab is in front, brings its chat forward", async () => {
  const conversationSearch: ConversationSearchApi = {
    search: async (_session, _query, id) => ({
      request_id: id,
      hits: [],
      state: "ready",
      reason: "",
      coverage: "complete",
    }),
    anchor: async () => {
      throw new Error("unused");
    },
  };
  const fake = fakeTerminals();
  const { socket } = await mount(fake.terminals, { props: { conversationSearch } });
  fake.list([row(X)]);
  await settled();
  act(() =>
    socket.receive(
      frame(1, "user.message", {
        text: "find the needle",
        command: "",
        at: new Date().toISOString(),
      }),
    ),
  );
  await openLiveRow(`terminal:${X}`);
  expect(focusedGroup(stored()).active).toBe("t1");

  fireEvent.change(screen.getByRole("textbox", { name: "Search conversation", hidden: true }), {
    target: { value: "needle" },
  });
  const panel = screen.getByRole("region", { name: "Search conversation", hidden: true });
  const found = await within(panel).findByRole("button", { name: /needle/, hidden: true });
  await act(async () => {
    fireEvent.click(found);
  });
  await vi.waitFor(() => expect(focusedGroup(stored()).active).toBe(A));
});
