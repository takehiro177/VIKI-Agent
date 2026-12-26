// The Files tab's Explorer inside App: what it reads and when (never while the tab is not on
// screen; one read set on show, on a view switch and on a landed reply, for the view in front),
// that a chat remembers its view, and what a click opens. The rows and views themselves are
// `RightRail/Explorer.unit.test`; the sources' own gates are `RightRail/explorerSources.unit.test`.
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { type FakeRest, fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import type { BotFiles, BotRow, BotsApi } from "../../clients/messaging/botsApi";
import {
  blankProfileDocument,
  type ProfileApi,
  type ProfileSummary,
} from "../../clients/profiles/profileApi";
import type {
  PreparedProfilePreview,
  ProfileLaunchApi,
} from "../../clients/profiles/profileLaunchApi";
import type { Envelope, EventMap } from "../../protocol";
import * as explorerTree from "../../state/explorerTree";
import { serializeLayout } from "../../state/paneFormat";
import { openFileTab, openTab, singlePane } from "../../state/panes";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import type { VaultApi } from "../../state/vaultApi";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import { CODE_CHAT, emptyRootsApi, openListedChat, restWithChat } from "../projects/testProjects";

const USAGE = { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 };

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  // Hand the visibility getters back to the prototype's own.
  Reflect.deleteProperty(document, "visibilityState");
  Reflect.deleteProperty(document, "hidden");
});

async function settled() {
  await act(async () => {
    for (let i = 0; i < 12; i++) await Promise.resolve();
  });
}
async function click(element: Element) {
  await act(async () => {
    fireEvent.click(element);
  });
  await settled();
}

let seq = 0;
function frame<K extends keyof EventMap>(sessionId: string, type: K, data: EventMap[K]): Envelope {
  seq += 1;
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type,
    session_id: sessionId,
    seq,
    data,
  } as Envelope;
}
type Socket = { receive: (m: unknown) => void };
/** One finished turn: the cue App reads as "a reply landed". */
async function reply(socket: Socket, sessionId: string) {
  await act(async () => {
    socket.receive(frame(sessionId, "turn.started", { turn_id: `t${seq}` }));
    socket.receive(
      frame(sessionId, "turn.done", {
        status: "success",
        usage: USAGE,
        context_percent: null,
        duration_ms: 1,
      }),
    );
  });
  await settled();
}
/** A streamed token of a running reply: it moves App's state but no Explorer input. */
async function token(socket: Socket, sessionId: string, text: string) {
  await act(async () => {
    socket.receive(frame(sessionId, "text.delta", { block_id: "b1", text }));
  });
  await settled();
}

/** One finished turn in which the chat used `tool` on `path` (a path relative to the chat's folder). */
async function touch(
  socket: Socket,
  sessionId: string,
  tool: "Read" | "Edit",
  path: string,
  id: string,
) {
  await act(async () => {
    socket.receive(frame(sessionId, "turn.started", { turn_id: `t${seq}` }));
    socket.receive(
      frame(sessionId, "tool.started", {
        block_id: id,
        tool,
        row: { head: tool, rest: path, tail: "" },
        parent_id: "",
        artifact: {
          artifact_id: id,
          kind: "file",
          operation: tool === "Read" ? "read" : "edit",
          path,
          path_state: "workspace_relative",
        },
      }),
    );
    socket.receive(
      frame(sessionId, "tool.done", {
        block_id: id,
        is_error: false,
        summary: "",
        preview: "",
        tail: "",
        artifact: {
          artifact_id: id,
          observation: "result",
          byte_size: 1,
          sha256: "",
          preview: "",
          truncated: false,
          source_revision: "",
          detail_ref: null,
        },
      }),
    );
    socket.receive(
      frame(sessionId, "turn.done", {
        status: "success",
        usage: USAGE,
        context_percent: null,
        duration_ms: 1,
      }),
    );
  });
  await settled();
}

/** The document reports `state`, as a window does when it is minimised or restored. */
function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => state === "hidden" });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

/** A viewport of `width` px that announces a resize the way a window does. */
function stubViewport(width: number) {
  let current = width;
  const listeners = new Map<string, Set<(event: MediaQueryListEvent) => void>>();
  const matches = (query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query)?.[1];
    return min !== undefined && current >= Number(min);
  };
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    get matches(): boolean {
      return matches(query);
    },
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      const registered = listeners.get(query) ?? new Set();
      registered.add(listener);
      listeners.set(query, registered);
    },
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) => {
      listeners.get(query)?.delete(listener);
    },
  }));
  return {
    resizeTo(next: number) {
      const before = new Map([...listeners.keys()].map((query) => [query, matches(query)]));
      current = next;
      act(() => {
        for (const [query, registered] of listeners) {
          if (before.get(query) === matches(query)) continue;
          const event = Object.assign(new Event("change"), {
            matches: matches(query),
            media: query,
          });
          for (const listener of registered) listener(event as MediaQueryListEvent);
        }
      });
    },
  };
}

const railTabs = () => screen.queryByRole("tablist", { name: "Right sidebar" });
async function railTab(name: string) {
  if (!railTabs()) await click(screen.getByRole("button", { name: "VIKI panel" }));
  await click(within(railTabs() as HTMLElement).getByRole("tab", { name }));
}
const explorer = () => screen.getByRole("region", { name: "Explorer" });
const viewButton = (name: string) =>
  within(screen.getByRole("group", { name: "Explorer view" })).getByRole("button", { name });

// ---- a code folder's chat ------------------------------------------------------------------

const A = "55555555-5555-4555-8555-555555555555";
const alpha = workspaceFixture({
  workspace_id: A,
  kind: "code",
  name: "Alpha",
  root: "D:\\Code\\Alpha",
  root_physical_id: "physical-Alpha",
});

/** `changed`: a.ts carries a git letter, so the Explorer opens it with its diff (Am-1). */
function codeApi(options: { changed?: boolean; names?: string[] } = {}) {
  return {
    tree: vi.fn<CodeApi["tree"]>(async (_id, path) => ({
      path,
      entries: (options.names ?? ["a.ts"]).map((name) => ({
        name,
        type: "file" as const,
        size: 10,
      })),
      truncated: false,
    })),
    file: vi.fn<CodeApi["file"]>(async (_id, path) => ({
      path,
      size: 10,
      sha256: "a".repeat(64),
      encoding: "utf-8",
      newline: "lf",
      text: "first line\nsecond line",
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
      entries: options.changed
        ? [
            {
              path: "a.ts",
              orig_path: null,
              index: ".",
              worktree: "M",
              kind: "tracked",
              private: false,
            },
          ]
        : [],
      truncated: false,
    })),
    diff: vi.fn<CodeApi["diff"]>(async (_id, path) => ({
      path,
      text: "@@ -1 +1 @@\n+changed line",
      reason: null,
    })),
    search: vi.fn<CodeApi["search"]>(),
    save: vi.fn<CodeApi["save"]>(),
  } satisfies CodeApi;
}

/** A session-organization client: with it the panes are drawn and a file opens as a tab. */
function organization(): SessionMetadataApi {
  return {
    list: async () => [],
    patch: async () => {
      throw new Error("unused");
    },
    remove: async () => true,
  };
}
/** The strip's tab names; a preview tab's reads "name (preview)". */
const tabLabels = () =>
  [...document.querySelectorAll(".session-tab-label")].map((label) => label.textContent);

async function mountCode(
  options: {
    client?: boolean;
    empty?: boolean;
    width?: number;
    changed?: boolean;
    names?: string[];
    /** Draw the panes, so the Explorer's file opens as a tab of the chat's strip. */
    tabs?: boolean;
  } = {},
) {
  const viewport = options.width ? stubViewport(options.width) : null;
  const fake = fakeViki();
  const stored = settingsFixture({ "onboarding.completed": true });
  const shell = fakeShellApi({
    settings: stored,
    capabilities: capabilitiesFixture({
      workspace: {
        shared_scratch: false,
        chat_only: false,
        active: {
          id: A,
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
    workspaces: {
      ...listingFixture(options.empty ? [] : [{ ...alpha }, workspaceFixture()]),
      active_id: A,
      chat_only: false,
    },
  });
  const code = codeApi({
    changed: options.changed ?? false,
    ...(options.names ? { names: options.names } : {}),
  });
  let result!: ReturnType<typeof render>;
  await act(async () => {
    result = render(
      <App
        viki={fake.viki}
        rest={restWithChat()}
        durable={fakeDurable()}
        shell={shell}
        {...(options.tabs ? { organization: organization() } : {})}
        {...(options.client === false ? {} : { codeApi: code })}
      />,
    );
    fake.socket.open();
  });
  await settled();
  await openListedChat();
  return { ...result, ...fake, code, viewport };
}

test("with Home selected no tree or changes read is made, however many replies land; Files reads once on show", async () => {
  const { code, socket } = await mountCode();
  expect(code.tree).not.toHaveBeenCalled();
  await reply(socket, CODE_CHAT);
  expect(code.tree).not.toHaveBeenCalled();
  expect(code.changes).not.toHaveBeenCalled();

  await railTab("Files");
  expect(code.tree).toHaveBeenCalledTimes(1);
  expect(code.changes).toHaveBeenCalledTimes(1);

  // The Explorer stays mounted behind Home, and reads nothing there.
  await railTab("Home");
  await reply(socket, CODE_CHAT);
  await reply(socket, CODE_CHAT);
  expect(code.tree).toHaveBeenCalledTimes(1);
  expect(code.changes).toHaveBeenCalledTimes(1);
  expect(code.search).not.toHaveBeenCalled();
});

test("a landed reply reads the tree and the changes again, once, while Files is shown", async () => {
  const { code, socket } = await mountCode();
  await railTab("Files");
  expect(code.tree).toHaveBeenCalledTimes(1);

  await reply(socket, CODE_CHAT);
  expect(code.tree).toHaveBeenCalledTimes(2);
  expect(code.changes).toHaveBeenCalledTimes(2);
  // Every read of the tree asks for the root, since no folder is open.
  expect(code.tree.mock.calls.map((call) => call[1])).toEqual(["", ""]);
});

test("a streamed token reads nothing and runs no flattenRows", async () => {
  const flatten = vi.spyOn(explorerTree, "flattenRows");
  const { code, socket } = await mountCode();
  await railTab("Files");
  expect(within(explorer()).getByRole("button", { name: "a.ts" })).toBeTruthy();
  await settled();
  const rowsBefore = flatten.mock.calls.length;
  expect(rowsBefore).toBeGreaterThan(0);

  await act(async () => {
    socket.receive(frame(CODE_CHAT, "turn.started", { turn_id: "tok" }));
  });
  for (const text of ["a", "b", "c", "d"]) await token(socket, CODE_CHAT, text);
  expect(flatten.mock.calls.length).toBe(rowsBefore);
  expect(code.tree).toHaveBeenCalledTimes(1);
  expect(code.changes).toHaveBeenCalledTimes(1);
});

test("a docked sidebar collapsed by its separator reads nothing; expanding it reads once", async () => {
  const { code, socket } = await mountCode();
  await railTab("Files");
  expect(code.tree).toHaveBeenCalledTimes(1);

  const separator = screen.getByRole("separator", { name: "Resize right rail" });
  await act(async () => {
    fireEvent.keyDown(separator, { key: "Enter" });
  });
  await settled();
  await reply(socket, CODE_CHAT);
  await reply(socket, CODE_CHAT);
  expect(code.tree).toHaveBeenCalledTimes(1);
  expect(code.changes).toHaveBeenCalledTimes(1);

  await act(async () => {
    fireEvent.keyDown(separator, { key: "Enter" });
  });
  await settled();
  // Two replies landed while it was off screen, and they read once between them.
  expect(code.tree).toHaveBeenCalledTimes(2);
  expect(code.changes).toHaveBeenCalledTimes(2);
});

test("a shut drawer in a narrow window reads nothing; opening it reads once", async () => {
  const { code, socket, viewport } = await mountCode({ width: 1400 });
  await railTab("Files");
  expect(code.tree).toHaveBeenCalledTimes(1);

  // Below 1280 px the sidebar is a drawer, and a shut one is not on screen.
  viewport?.resizeTo(1000);
  await settled();
  expect(railTabs()).toBeNull();
  await reply(socket, CODE_CHAT);
  expect(code.tree).toHaveBeenCalledTimes(1);
  expect(code.changes).toHaveBeenCalledTimes(1);

  viewport?.resizeTo(1400);
  await settled();
  expect(code.tree).toHaveBeenCalledTimes(2);
  expect(code.changes).toHaveBeenCalledTimes(2);
});

// A drawer closes on the first click of a double click, so "Double-click keeps it" cannot hold there.
test("the click hint shows in a docked sidebar and not in the drawer", async () => {
  const hint = "Click previews a file as a tab. Double-click keeps it.";
  const docked = await mountCode({ width: 1400 });
  await railTab("Files");
  expect(within(explorer()).queryByText(hint)).not.toBeNull();

  docked.viewport?.resizeTo(1000);
  await settled();
  await railTab("Files");
  expect(within(explorer()).queryByText(hint)).toBeNull();
});

test("a hidden document reads nothing, a reply while hidden reads once on show", async () => {
  const { code, socket } = await mountCode();
  await railTab("Files");
  expect(code.tree).toHaveBeenCalledTimes(1);

  setVisibility("hidden");
  await settled();
  await reply(socket, CODE_CHAT);
  await reply(socket, CODE_CHAT);
  expect(code.tree).toHaveBeenCalledTimes(1);
  expect(code.changes).toHaveBeenCalledTimes(1);

  setVisibility("visible");
  await settled();
  expect(code.tree).toHaveBeenCalledTimes(2);
  expect(code.changes).toHaveBeenCalledTimes(2);
});

test("a click opens a code file in the center as today, and so does a double click", async () => {
  const { code } = await mountCode();
  // Highlighting can split one line across several spans before either assertion runs.
  const previewLines = () => {
    const content = screen.getByRole("region", { name: "Code content" });
    return [...content.querySelectorAll(".code-text")].map((line) => line.textContent);
  };
  await railTab("Files");
  await click(within(explorer()).getByRole("button", { name: "a.ts" }));
  expect(code.file).toHaveBeenCalledTimes(1);
  expect(code.file.mock.calls[0]?.[1]).toBe("a.ts");
  expect(code.diff).not.toHaveBeenCalled();
  expect(previewLines()).toEqual(["first line", "second line"]);

  await click(screen.getByRole("button", { name: "Close code preview" }));
  expect(screen.queryByRole("region", { name: "Code content" })).toBeNull();
  await act(async () => {
    fireEvent.doubleClick(within(explorer()).getByRole("button", { name: "a.ts" }));
  });
  await settled();
  expect(code.file).toHaveBeenCalledTimes(2);
  expect(previewLines()).toEqual(["first line", "second line"]);
});

test("a file with a git letter opens with its diff, by click and by double click (Am-1)", async () => {
  const { code } = await mountCode({ changed: true });
  await railTab("Files");
  await click(within(explorer()).getByRole("button", { name: "a.ts" }));
  expect(code.diff).toHaveBeenCalledTimes(1);
  expect(code.diff).toHaveBeenLastCalledWith(A, "a.ts", expect.anything());
  expect(
    within(screen.getByRole("region", { name: "Code content" })).getByText("+changed line"),
  ).toBeTruthy();

  await click(screen.getByRole("button", { name: "Close code preview" }));
  await act(async () => {
    fireEvent.doubleClick(within(explorer()).getByRole("button", { name: "a.ts" }));
  });
  await settled();
  expect(code.diff).toHaveBeenCalledTimes(2);
});

test("with the panes drawn a click opens a preview tab and a double click a kept one (AC-10)", async () => {
  const { code } = await mountCode({ tabs: true, names: ["a.ts", "b.ts"] });
  await railTab("Files");
  await click(within(explorer()).getByRole("button", { name: "a.ts" }));
  expect(tabLabels()).toContain("a.ts (preview)");
  expect(screen.getByRole("button", { name: "Keep open" })).toBeTruthy();
  expect(code.file.mock.calls.map((call) => call[1])).toEqual(["a.ts"]);

  // The next click replaces the preview in place.
  await click(within(explorer()).getByRole("button", { name: "b.ts" }));
  expect(tabLabels()).toContain("b.ts (preview)");
  expect(tabLabels().some((label) => label?.startsWith("a.ts"))).toBe(false);

  // A double click opens a kept tab beside the preview, and the preview stays.
  await act(async () => {
    fireEvent.doubleClick(within(explorer()).getByRole("button", { name: "a.ts" }));
  });
  await settled();
  expect(tabLabels()).toContain("a.ts");
  expect(tabLabels()).toContain("b.ts (preview)");
  expect(screen.queryByRole("button", { name: "Keep open" })).toBeNull();
});

test("with the panes drawn a changed file opens its diff in a preview tab and in a kept one (Am-1)", async () => {
  const { code } = await mountCode({ tabs: true, changed: true, names: ["a.ts", "b.ts"] });
  await railTab("Files");
  await click(within(explorer()).getByRole("button", { name: "a.ts" }));
  expect(tabLabels()).toContain("a.ts (preview)");
  expect(code.diff).toHaveBeenLastCalledWith(A, "a.ts", expect.anything());
  expect(screen.getByText("+changed line")).toBeTruthy();

  // b.ts is unchanged: it replaces the preview and reads no diff.
  await click(within(explorer()).getByRole("button", { name: "b.ts" }));
  expect(code.diff).toHaveBeenCalledTimes(1);

  await act(async () => {
    fireEvent.doubleClick(within(explorer()).getByRole("button", { name: "a.ts" }));
  });
  await settled();
  expect(code.diff).toHaveBeenCalledTimes(2);
  expect(screen.getByText("+changed line")).toBeTruthy();
});

test("a code chat's marks reach the Explorer: a dot on the file it changed, a ring on the one it read", async () => {
  const { socket } = await mountCode({ names: ["a.ts", "b.ts"] });
  await touch(socket, CODE_CHAT, "Edit", "a.ts", "e1");
  await touch(socket, CODE_CHAT, "Read", "b.ts", "r1");
  await railTab("Files");
  expect(
    within(explorer()).getByRole("button", { name: "a.ts", description: "Changed in this chat" }),
  ).toBeTruthy();
  expect(
    within(explorer()).getByRole("button", { name: "b.ts", description: "Read in this chat" }),
  ).toBeTruthy();
});

test.each([
  ["no code client", { client: false }],
  ["no registered folder", { empty: true }],
])(
  "with %s the Explorer says there is nothing to browse and reads nothing",
  async (_name, options) => {
    const { code } = await mountCode(options);
    await railTab("Files");
    expect(within(explorer()).getByText("Nothing to browse in this chat.")).toBeTruthy();
    expect(within(explorer()).queryByRole("group", { name: "Explorer view" })).toBeNull();
    expect(code.tree).not.toHaveBeenCalled();
    expect(code.changes).not.toHaveBeenCalled();
  },
);

// ---- a vault with a Bot's chat and a plain chat --------------------------------------------

const BOT = "00000000-0000-4000-8000-000000000001";
const PROFILE = "00000000-0000-4000-8000-000000000002";
const BOT_CHAT = "00000000-0000-4000-8000-000000000003";
const PREPARED = "00000000-0000-4000-8000-000000000005";
const PLAIN = "00000000-0000-4000-8000-0000000000c1";
const STAMP = "2026-12-07T00:00:00.000Z";

const identity = blankProfileDocument().identity;
identity.name = "Research";
identity.purpose = "Look things up";
const bot: BotRow = {
  bot_id: BOT,
  profile_id: PROFILE,
  workspace_id: FAKE_WORKSPACE_ID,
  chat_session_id: BOT_CHAT,
  state_revision: 1,
  created_at: STAMP,
  updated_at: STAMP,
  profile: { revision: 1, archived: false, identity },
  workspace: { name: "My notes", policy: "ordinary", active: true },
  chat: { profile_revision: 1, started: false, archived: false },
  routine_ids: [],
  delivery: { enabled: false, available: false, reason: "not_connected" },
  latest_delivery: null,
};
const prepared: PreparedProfilePreview = {
  launchable: true,
  fields: [],
  blockers: [],
  warnings: [],
  prefs: { mode: "default", effort: "high", model: null },
  session_id: BOT_CHAT,
  profile_id: PROFILE,
  profile_revision: 1,
  generation: PREPARED,
  workspace_id: FAKE_WORKSPACE_ID,
  workspace_revision: 1,
  policy: "ordinary",
  policy_revision: 1,
  settings_revision: 0,
  runtime: "claude",
  capability_key: "a".repeat(64),
  draft: { key: BOT_CHAT, revision: 0, text: "", saved_at: null, attachments: [] },
  identity: { ...identity, profile_revision: 1 },
  started: false,
};

/** One note at the root and one memory note of the Bot, so both views have a row to show. */
const NOTE = "idea.md";
const MEMORY = `bot-memory/${BOT}/remember.md`;
/** Where a Bot's memory lives when the app keeps it, not the vault (an activated-by-the-app vault). */
const APP_MEMORY = `${BOT}/remember.md`;
/** What the vault answers for `idea.md` when a test reads it: a note with a title and a body. */
const NOTE_TEXT = "---\ntype: note\n---\n\n# Idea\n\nA fresh idea about the plan.";
const noteAnswer = (ref: string) => ({
  note: {
    ref,
    title: "Idea",
    text: NOTE_TEXT,
    source: NOTE_TEXT,
    sha256: "a".repeat(64),
    frontmatter_error: null,
  },
  resolved_links: [],
  partial: false,
  partial_reasons: [],
  omitted: 0,
});
function fakeVault(memory = MEMORY, readable = false) {
  const listing = {
    entries: [
      { ref: NOTE, modified: 2 },
      { ref: memory, modified: 1 },
    ],
    partial: false,
    partial_reasons: [],
    omitted: 0,
  };
  return {
    entries: vi.fn().mockResolvedValue(listing),
    metadata: vi.fn().mockResolvedValue({
      items: [{ state: "ready", display_metadata: { display_title: "Remember" } }],
      partial: false,
      partial_reasons: [],
      read_bytes: 0,
      omitted: 0,
    }),
    note: vi.fn((_id: string, ref: string) =>
      readable && ref === NOTE ? Promise.resolve(noteAnswer(ref)) : new Promise<never>(() => {}),
    ),
    backlinks: vi.fn(() => new Promise<never>(() => {})),
    history: vi.fn(() => new Promise<never>(() => {})),
    bookmarks: vi.fn().mockResolvedValue({ bookmarks: [] }),
    saveNote: vi.fn(),
  };
}

function mountVault(
  options: {
    kept?: "app";
    project?: boolean;
    /** Draw the panes, so a note opens as a tab; the vault then answers a read of `idea.md`. */
    tabs?: boolean;
  } = {},
) {
  const vault = fakeVault(options.kept === "app" ? APP_MEMORY : MEMORY, options.tabs);
  const rest: FakeRest = fakeRest({
    sessions: [
      sessionRow({ session_id: BOT_CHAT, title: "Research" }),
      sessionRow({ session_id: PLAIN, title: "Plain chat" }),
    ],
  });
  const botRow: BotRow = bot;
  const bots = {
    groups: vi.fn().mockResolvedValue({ threads: [] }),
    removeGroup: vi.fn().mockResolvedValue(undefined),
    threads: vi.fn().mockResolvedValue({ bot_id: BOT, threads: [], has_more: false }),
    list: vi.fn().mockResolvedValue({
      bots: [botRow],
      scheduler: { state: "running", attended: true, paused: false },
    }),
    get: vi
      .fn()
      .mockResolvedValue({ bot: botRow, chat_status: { state: "prepared", blockers: [] } }),
    create: vi.fn(),
    chat: vi.fn().mockResolvedValue({ bot_id: BOT, state_revision: 1, preview: prepared }),
    newChat: vi.fn(),
    setDelivery: vi.fn(),
    remove: vi.fn(),
    reset: vi.fn(),
    files: vi.fn<(botId: string, signal?: AbortSignal) => Promise<BotFiles>>(async () => ({
      bot_id: BOT,
      files: [],
      state: "ready",
      reason: "",
      scanned: 0,
      total: 0,
    })),
  } satisfies BotsApi;
  const profiles: ProfileApi = {
    list: vi.fn().mockResolvedValue([
      {
        profile_id: PROFILE,
        revision: 1,
        current_revision: 1,
        state_revision: 1,
        archived: false,
        created_at: STAMP,
        updated_at: STAMP,
        identity,
        runtime: blankProfileDocument().runtime,
        provenance: blankProfileDocument().provenance,
      } satisfies ProfileSummary,
    ]),
    get: vi.fn(),
    create: vi.fn(),
    revise: vi.fn(),
    archive: vi.fn(),
    duplicate: vi.fn(),
    compare: vi.fn(),
  };
  const launch: ProfileLaunchApi = {
    capabilities: vi.fn(),
    models: vi.fn().mockResolvedValue({ models: [] }),
    prepare: vi.fn(),
    inspect: vi.fn().mockResolvedValue(prepared),
  };
  const policy = options.kept === "app" ? "existing_readonly" : "ordinary";
  const workspace = workspaceFixture({ policy, root_physical_id: "12:34" });
  const shell = fakeShellApi({
    settings: settingsFixture({ "onboarding.completed": true }),
    capabilities: capabilitiesFixture({
      workspace: {
        active: {
          id: FAKE_WORKSPACE_ID,
          name: workspace.name,
          kind: "vault",
          policy,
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
      ...listingFixture(options.project ? [workspace, { ...alpha }] : [workspace]),
      active_id: FAKE_WORKSPACE_ID,
      selected_id: FAKE_WORKSPACE_ID,
      selected_by: "registration",
      chat_only: false,
    },
  });
  const { viki, socket } = fakeViki();
  const props: AppProps = {
    viki,
    rest,
    durable: fakeDurable(),
    shell,
    ...(options.tabs ? { organization: organization() } : {}),
    botsApi: bots,
    profileApi: profiles,
    profileLaunchApi: launch,
    vaultApi: vault as unknown as VaultApi,
    ...(options.project ? { codeApi: codeApi({}), rootsApi: emptyRootsApi() } : {}),
    ...(options.kept === "app" ? { appMemoryApi: vault as unknown as VaultApi } : {}),
  };
  render(<App {...props} />);
  act(() => socket.open());
  return { vault, rest, socket };
}

/** The Bot's main chat in front, through the Bots page as a person opens it. */
async function openBotChat() {
  const trigger = screen.getByRole("button", { name: "Add or manage Bots" });
  trigger.focus();
  await act(async () => {
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("menuitem", { name: "Manage Bots" }));
  });
  await click(screen.getByRole("button", { name: "Research" }));
  await click(screen.getByRole("button", { name: "Open conversation" }));
}

test("a chat keeps its view and Changed only across a chat switch and back", async () => {
  const { vault } = mountVault();
  await settled();
  await openBotChat();
  await railTab("Files");
  // A Bot's chat opens on its Bot view, and a plain chat of the vault on the Vault view.
  expect(viewButton("Bot").getAttribute("aria-pressed")).toBe("true");
  await click(viewButton("Vault"));
  await click(screen.getByRole("button", { name: "Changed only" }));
  expect(viewButton("Vault").getAttribute("aria-pressed")).toBe("true");

  await openListedChat(PLAIN);
  expect(viewButton("Vault").getAttribute("aria-pressed")).toBe("true");
  expect(
    within(screen.getByRole("group", { name: "Explorer view" })).queryByRole("button", {
      name: "Bot",
    }),
  ).toBeNull();
  expect(screen.getByRole("button", { name: "Changed only" }).getAttribute("aria-pressed")).toBe(
    "false",
  );

  // The Bot's main chat is not a listed row: it comes back through the Bots page.
  await openBotChat();
  expect(viewButton("Vault").getAttribute("aria-pressed")).toBe("true");
  expect(viewButton("Bot").getAttribute("aria-pressed")).toBe("false");
  expect(screen.getByRole("button", { name: "Changed only" }).getAttribute("aria-pressed")).toBe(
    "true",
  );
  expect(vault.entries).toHaveBeenCalled();
  // Three chat switches, two through the Bots page: about 3 s alone, past 5 s under a full suite's load.
});

test("a view switch and a landed reply read the view in front only", async () => {
  const { vault, rest, socket } = mountVault();
  await settled();
  await openBotChat();
  await railTab("Files");
  expect(viewButton("Bot").getAttribute("aria-pressed")).toBe("true");
  expect(within(explorer()).getByRole("button", { name: "Remember" })).toBeTruthy();
  const railsAfterShow = rest.calls.filter((call) => call === "rails").length;

  // Vault: the notes once, and the vault's own rails read beside it.
  let entries = vault.entries.mock.calls.length;
  await click(viewButton("Vault"));
  expect(vault.entries.mock.calls.length).toBe(entries + 1);
  expect(within(explorer()).getByRole("button", { name: NOTE })).toBeTruthy();
  expect(rest.calls.filter((call) => call === "rails").length).toBe(railsAfterShow + 1);

  // A reply in the Vault view reads the notes again and the Bot's memory not at all.
  entries = vault.entries.mock.calls.length;
  vault.metadata.mockClear();
  await reply(socket, BOT_CHAT);
  expect(vault.entries.mock.calls.length).toBe(entries + 1);
  expect(vault.metadata).not.toHaveBeenCalled();

  // Back to the Bot view: its memory, once.
  entries = vault.entries.mock.calls.length;
  await click(viewButton("Bot"));
  expect(vault.entries.mock.calls.length).toBe(entries + 1);
  expect(vault.metadata).toHaveBeenCalledTimes(1);
  // Opens a Bot's chat through the Bots page and reads three views: past 5 s under a full suite's load.
});

test("with Home selected neither the notes nor the Bot's memory are read", async () => {
  const { vault, socket } = mountVault();
  await settled();
  await openBotChat();
  await railTab("Files");
  await railTab("Home");
  const entries = vault.entries.mock.calls.length;
  vault.metadata.mockClear();
  await reply(socket, BOT_CHAT);
  await reply(socket, BOT_CHAT);
  // The Home tab's own Bot activity may read; the Explorer's memory read would ask for metadata.
  expect(vault.metadata).not.toHaveBeenCalled();
  expect(vault.entries.mock.calls.length).toBeLessThanOrEqual(entries + 2);
  await railTab("Files");
  expect(vault.metadata).toHaveBeenCalledTimes(1);
});

test("with no room for a tab a vault note opens in the Vault view, by click (AC-16)", async () => {
  mountVault();
  await settled();
  await openListedChat(PLAIN);
  await railTab("Files");
  expect(viewButton("Vault").getAttribute("aria-pressed")).toBe("true");
  await click(within(explorer()).getByRole("button", { name: NOTE }));
  // The Vault page is in front (the Explorer's sidebar is not part of it) and starts reading.
  expect(screen.getByText("Browse your notes and their context.")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Explorer" })).toBeNull();
});

/** A note tab as the chat's strip shows it: its title as the heading, its body as text. */
function expectNoteTab() {
  expect(screen.getByRole("heading", { name: "Idea" })).toBeTruthy();
  expect(screen.getByText("A fresh idea about the plan.")).toBeTruthy();
}

test("a vault note opens as a tab with its title and body, and Edit opens it in the Vault view (AC-16)", async () => {
  const { vault } = mountVault({ tabs: true });
  await settled();
  await openListedChat(PLAIN);
  await railTab("Files");
  await click(within(explorer()).getByRole("button", { name: NOTE }));
  expect(tabLabels()).toContain("idea.md (preview)");
  expectNoteTab();
  expect(vault.note).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, NOTE, expect.any(AbortSignal));
  expect(screen.queryByText("Browse your notes and their context.")).toBeNull();
  // The note's own first heading is the title, shown once.
  expect(screen.getAllByText("Idea")).toHaveLength(1);

  await click(screen.getByRole("button", { name: "Edit" }));
  expect(screen.getByText("Browse your notes and their context.")).toBeTruthy();
});

test("returning from a Vault save shows the updated text in the open note tab", async () => {
  const { vault } = mountVault({ tabs: true });
  vault.entries.mockResolvedValue({
    entries: [{ ref: NOTE, title: "Idea", modified: 2 }],
    partial: false,
    partial_reasons: [],
    omitted: 0,
  });
  await settled();
  await openListedChat(PLAIN);
  await railTab("Files");
  await act(async () => {
    fireEvent.doubleClick(within(explorer()).getByRole("button", { name: NOTE }));
  });
  await settled();
  expectNoteTab();
  const saved = "# Idea\n\nRevised in the Vault view.";
  vault.saveNote.mockImplementation(async () => {
    const updated = noteAnswer(NOTE);
    updated.note.source = saved;
    updated.note.text = saved;
    updated.note.sha256 = "b".repeat(64);
    vault.note.mockResolvedValue(updated);
    return { status: "saved", cleanup_pending: false, operation_id: FAKE_WORKSPACE_ID };
  });
  await click(screen.getByRole("button", { name: "Edit" }));
  await click(await screen.findByRole("button", { name: "Edit note" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Markdown" }), { target: { value: saved } });
  await click(screen.getByRole("button", { name: "Save note" }));
  expect(vault.saveNote).toHaveBeenCalledOnce();
  await click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByText("Revised in the Vault view.")).toBeTruthy();
  expect(screen.queryByText("A fresh idea about the plan.")).toBeNull();
});

test("a double click keeps the note tab, and a kept note tab survives a reload (AC-16)", async () => {
  mountVault({ tabs: true });
  await settled();
  await openListedChat(PLAIN);
  await railTab("Files");
  await act(async () => {
    fireEvent.doubleClick(within(explorer()).getByRole("button", { name: NOTE }));
  });
  await settled();
  expect(tabLabels()).toContain("idea.md");
  expectNoteTab();

  // The window loads again from the layout it saved.
  cleanup();
  mountVault({ tabs: true });
  await settled();
  expect(tabLabels()).toContain("idea.md");
  expectNoteTab();
});

test("the Vault view marks the note whose tab is in front, and none once the chat is in front (AC-16)", async () => {
  mountVault({ tabs: true });
  await settled();
  await openListedChat(PLAIN);
  await railTab("Files");
  await act(async () => {
    fireEvent.doubleClick(within(explorer()).getByRole("button", { name: NOTE }));
  });
  await settled();
  expectNoteTab();
  const row = () => within(explorer()).getByRole("button", { name: NOTE });
  expect(row().getAttribute("aria-current")).toBe("true");

  // The chat's own tab comes back in front: the kept note tab stays, but nothing is marked.
  await click(document.getElementById(`session-tab-${PLAIN}`) as HTMLElement);
  expect(screen.queryByRole("heading", { name: "Idea" })).toBeNull();
  expect(row().getAttribute("aria-current")).toBeNull();
});

test("a restored note tab of a folder this window does not hold drops, one of the open vault stays (AC-16)", async () => {
  const OTHER = "66666666-6666-4666-8666-666666666666";
  const stored = (workspaceId: string) => {
    const layout = openFileTab(openTab(singlePane(), PLAIN), { workspaceId, ref: NOTE }, "keep");
    if (!layout) throw new Error("no file tab");
    window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(layout));
  };
  stored(OTHER);
  mountVault({ tabs: true });
  await settled();
  await settled();
  expect(tabLabels()).not.toContain("idea.md");
  expect(screen.queryByRole("heading", { name: "Idea" })).toBeNull();

  cleanup();
  window.sessionStorage.clear();
  stored(FAKE_WORKSPACE_ID);
  mountVault({ tabs: true });
  await settled();
  await settled();
  expect(tabLabels()).toContain("idea.md");
  expectNoteTab();
});

test("a vault chat's marks reach the notes of the Vault view", async () => {
  const { socket } = mountVault();
  await settled();
  await openListedChat(PLAIN);
  await touch(socket, PLAIN, "Edit", NOTE, "e1");
  await railTab("Files");
  expect(viewButton("Vault").getAttribute("aria-pressed")).toBe("true");
  expect(
    within(explorer()).getByRole("button", { name: NOTE, description: "Changed in this chat" }),
  ).toBeTruthy();
});

test("a Bot whose memory the app keeps shows no chat marks on it (D-8)", async () => {
  const { socket } = mountVault({ kept: "app" });
  await settled();
  await openBotChat();
  await touch(socket, BOT_CHAT, "Edit", APP_MEMORY, "e1");
  await railTab("Files");
  expect(viewButton("Bot").getAttribute("aria-pressed")).toBe("true");
  const row = within(explorer()).getByRole("button", { name: "Remember" });
  expect(row).toBeTruthy();
  expect(within(explorer()).queryByRole("button", { description: /in this chat/ })).toBeNull();
  // The same path in the Vault view is a vault note, so there the chat's mark would be wrong too.
  expect(viewButton("Vault").getAttribute("aria-disabled")).not.toBe("true");
});

test("a Bot's vault chat has no Project view of its own (D-7)", async () => {
  const { socket } = mountVault({ project: true });
  await settled();
  await openBotChat();
  await touch(socket, BOT_CHAT, "Edit", "a.ts", "e1");
  await railTab("Files");
  expect(
    within(screen.getByRole("group", { name: "Explorer view" }))
      .queryByRole("button", { name: "Project" })
      ?.getAttribute("aria-disabled") ?? "true",
  ).toBe("true");
});
