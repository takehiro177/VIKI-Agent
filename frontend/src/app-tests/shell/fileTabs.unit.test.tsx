/**
 * File tabs as App wires them (`openFile` beside `openCodeFile`): a file opens as a tab of the
 * chat's own strip in the chat's pane; a "Files in this chat" click opens a preview tab the next
 * click replaces in place, and a double click (on the row or the tab), Keep open or a first edit
 * keeps it; a file with unsaved changes opens kept; closing the file tab in front, or quoting
 * from it, shows the selected chat again; a kept tab comes back after a reload and a preview does
 * not; a file tab drags into another pane; and with no panes drawn, or no tab to make room, the
 * middle preview opens. The pane model, the preview line and the tab strip have their own suites.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, sessionRow } from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import type { ChatArchivesApi } from "../../clients/conversations/chatArchivesApi";
import type { ConversationSearchApi } from "../../clients/conversations/conversationSearchApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import type { AssetsApi } from "../../clients/media/assetsApi";
import { CHAT_DRAG_TYPE } from "../../components/Panes/paneDrop";
import type { EditorHandle, EditorOptions } from "../../components/Workbench/codemirror";
import { dirtyRefs, dropBuffer, putBuffer } from "../../state/codeBuffers";
import { parseLayout, serializeLayout } from "../../state/paneFormat";
import {
  focusGroup,
  moveTab,
  openFile,
  openFileTab,
  openTab,
  type PaneLayout,
  pinTab,
  singlePane,
} from "../../state/panes";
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

// Keep CodePreview real; only the lazy, layout-dependent editor facade is faked, as
// src/app-tests/shell/filePanes.unit.test.tsx does.
vi.mock("../../components/Workbench/codemirror", () => ({
  createEditor: async (options: EditorOptions): Promise<EditorHandle> => {
    const area = document.createElement("textarea");
    area.setAttribute("aria-label", options.label);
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

const CHAT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const CHAT2 = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TITLES: Record<string, string> = { [CHAT]: "Chat", [CHAT2]: "Second" };
const W = "55555555-5555-4555-8555-555555555555";
const TEXT = "first line\nsecond line";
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
  for (const ref of dirtyRefs(W)) dropBuffer(W, ref);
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

/** A code client whose tree lists a.ts and b.ts and whose files all read `TEXT`. */
function codeApi(): CodeApi {
  return {
    tree: vi.fn<CodeApi["tree"]>(async (_id, path) => ({
      path,
      entries: ["a.ts", "b.ts"].map((name) => ({ name, type: "file" as const, size: 10 })),
      truncated: false,
    })),
    file: vi.fn<CodeApi["file"]>(async (_id, path) => ({
      path,
      size: 10,
      sha256: "a".repeat(64),
      encoding: "utf-8",
      newline: "lf",
      text: TEXT,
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
    search: vi.fn(),
    save: vi.fn(),
  };
}

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

async function mount(
  options: { stored?: PaneLayout; chats?: readonly string[]; app?: Partial<AppProps> } = {},
) {
  if (options.stored)
    window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(options.stored));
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
        rest={fakeRest({
          sessions: (options.chats ?? [CHAT]).map((id) =>
            sessionRow({ session_id: id, title: TITLES[id] ?? "" }),
          ),
        })}
        durable={fakeDurable()}
        organization={organization()}
        shell={shell}
        codeApi={code}
        {...options.app}
      />,
    );
    fake.socket.open();
  });
  await settled();
  await settled();
  return { ...fake, code };
}

async function click(element: Element): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
  await settled();
}
async function doubleClick(element: Element): Promise<void> {
  await act(async () => {
    fireEvent.doubleClick(element);
  });
  await settled();
}

/** A tab dragged as a strip drags one: its id under `CHAT_DRAG_TYPE`, at (x, y). */
function tabDrag(type: string, id: string, x: number, y: number): Event {
  const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
  Object.defineProperty(event, "dataTransfer", {
    configurable: true,
    value: {
      types: [CHAT_DRAG_TYPE],
      getData: (kind: string) => (kind === CHAT_DRAG_TYPE ? id : ""),
    },
  });
  return event;
}
async function dropTab(target: HTMLElement, id: string, x: number, y: number): Promise<void> {
  act(() => {
    target.dispatchEvent(tabDrag("dragover", id, x, y));
  });
  await act(async () => {
    target.dispatchEvent(tabDrag("drop", id, x, y));
  });
  await settled();
}
/** jsdom lays nothing out: give `element` a box for the drop zones. */
function stubRect(element: HTMLElement, width: number, height: number): void {
  element.getBoundingClientRect = () =>
    ({ left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0 }) as DOMRect;
}

const paneSections = () => [...document.querySelectorAll<HTMLElement>("section.conversation.pane")];
const pane = (index: number) => paneSections()[index] as HTMLElement;
const centerPane = () => document.querySelector('[data-region="center-pane"]');
const conversation = () => document.querySelector("main.conversation") as HTMLElement;
const fileTexts = (root: ParentNode) =>
  [...root.querySelectorAll(".code-text")].map((line) => line.textContent);
const stripIds = (root: ParentNode = document) =>
  [...root.querySelectorAll<HTMLElement>('[role="tab"][id^="session-tab-"]')].map((tab) =>
    tab.id.slice("session-tab-".length),
  );
const tabOf = (id: string) => document.getElementById(`session-tab-${id}`) as HTMLElement;
const chatRow = () => document.querySelector(`.sess[data-session-id="${CHAT}"]`) as HTMLElement;
const isPreview = (id: string) =>
  tabOf(id).closest(".session-tab")?.hasAttribute("data-preview") ?? false;
const fileOfTab = (id: string) => document.querySelector(`#session-tab-${id} .session-tab-label`);
const storedLayout = () => parseLayout(window.sessionStorage.getItem(PANES_STORAGE_KEY));

async function openFilesTab(): Promise<void> {
  await click(
    within(screen.getByRole("tablist", { name: "Right sidebar" })).getByRole("tab", {
      name: "Files",
    }),
  );
}
const treeFile = (name: string) =>
  within(screen.getByRole("region", { name: "Explorer" })).getByRole("button", { name });

function readRow(id: string, path: string): ToolRowView {
  return {
    id,
    tool: "Read",
    row: { head: "Read", rest: path, tail: "" },
    done: true,
    isError: false,
    summary: "read",
    preview: "",
    artifactStart: {
      artifact_id: id,
      kind: "file",
      operation: "read",
      path,
      path_state: "workspace_relative",
    },
    artifactResult: {
      artifact_id: id,
      observation: "result",
      byte_size: 1,
      sha256: "",
      preview: "",
      truncated: false,
      source_revision: "",
      detail_ref: null,
    },
  };
}
/** CHAT's one turn read `paths`, so the right sidebar's "Files in this chat" lists them. */
async function chatRead(viki: ReturnType<typeof fakeViki>["viki"], paths: readonly string[]) {
  await act(async () => {
    viki.store.update(CHAT, (view) => ({
      ...view,
      turns: [
        {
          id: "t1",
          user: null,
          blocks: [
            { kind: "tools", id: "r0", rows: paths.map((path, i) => readRow(`r${i}`, path)) },
          ],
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
function chatFile(path: string): HTMLElement {
  const row = document.querySelector<HTMLElement>(`.digest-open[title="${path}"]`);
  if (!row) throw new Error(`no Files in this chat row for ${path}`);
  return row;
}

const chatAlone = () => openTab(singlePane(), CHAT);

function must(l: PaneLayout | null): PaneLayout {
  if (!l) throw new Error("no room for the tab");
  return l;
}

/** The chat alone, its Files tab open and its one turn having read src/a.ts and src/b.ts. */
async function chatWithFiles(options: { stored?: PaneLayout } = {}) {
  const mounted = await mount({ stored: options.stored ?? chatAlone() });
  await chatRead(mounted.viki, ["src/a.ts", "src/b.ts"]);
  await openFilesTab();
  return mounted;
}

test("a kept file tab leads with nothing: no chat mark and no model tooltip", async () => {
  await mount({ stored: chatAlone() });
  await openFilesTab();
  await doubleClick(treeFile("a.ts"));
  expect(tabOf("f1").querySelector(".session-tab-lead")).toBeNull();
  expect(tabOf("f1").getAttribute("title")).toBeNull();
});

test("an Explorer file opens as a kept tab at the end of the chat's own strip, in the chat's one pane", async () => {
  await mount({ stored: chatAlone() });
  await openFilesTab();

  await doubleClick(treeFile("a.ts"));

  // No new pane and no middle preview: the chat's own pane shows the file, its tab selected.
  expect(paneSections()).toHaveLength(0);
  expect(centerPane()).toBeNull();
  expect(stripIds()).toEqual([CHAT, "f1"]);
  expect(tabOf("f1").getAttribute("aria-selected")).toBe("true");
  expect(isPreview("f1")).toBe(false);
  expect(fileTexts(conversation())).toContain("first line");
  expect(storedLayout()?.root).toEqual({
    kind: "group",
    id: "g1",
    tabs: [CHAT, "f1"],
    active: "f1",
  });

  // The file shown again takes no second tab; the next file goes on the end.
  await doubleClick(treeFile("b.ts"));
  await doubleClick(treeFile("a.ts"));
  expect(stripIds()).toEqual([CHAT, "f1", "f2"]);
  expect(tabOf("f1").getAttribute("aria-selected")).toBe("true");
});

test("the Files tab's Explorer marks the file whose tab is in front, and no row once the chat is back", async () => {
  await mount({ stored: chatAlone() });
  await openFilesTab();
  const marked = () =>
    ["a.ts", "b.ts"].filter((name) => treeFile(name).getAttribute("aria-current") === "true");
  expect(marked()).toEqual([]);

  await doubleClick(treeFile("a.ts"));
  expect(marked()).toEqual(["a.ts"]);

  await doubleClick(treeFile("b.ts"));
  expect(marked()).toEqual(["b.ts"]);

  // The mark follows the tab in front, however it came there.
  await click(tabOf("f1"));
  expect(marked()).toEqual(["a.ts"]);

  await click(tabOf(CHAT));
  expect(marked()).toEqual([]);
});

test("closing the front file tab beside another file tab shows that file, and closing it shows the chat", async () => {
  await mount({ stored: chatAlone() });
  await openFilesTab();
  await doubleClick(treeFile("a.ts"));
  await doubleClick(treeFile("b.ts"));
  await click(tabOf("f1"));
  expect(stripIds()).toEqual([CHAT, "f1", "f2"]);

  // D-11: the side-tab rule, so the file beside it comes to the front, not the chat.
  await click(screen.getByRole("button", { name: "Close file" }));
  expect(stripIds()).toEqual([CHAT, "f2"]);
  expect(tabOf("f2").getAttribute("aria-selected")).toBe("true");
  expect(screen.queryByLabelText("Message")).toBeNull();

  await click(screen.getByRole("button", { name: "Close file" }));
  expect(stripIds()).toEqual([CHAT]);
  expect(screen.getByLabelText("Message")).toBeTruthy();
});

test("a click on a Files in this chat row opens a preview tab, and a click on another row replaces it in place", async () => {
  await chatWithFiles();

  await click(chatFile("src/a.ts"));
  expect(stripIds()).toEqual([CHAT, "f1"]);
  expect(isPreview("f1")).toBe(true);
  expect(screen.getByText("Preview · the next file replaces it")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Keep open" })).toBeTruthy();

  await click(chatFile("src/b.ts"));

  // One preview per pane: b.ts takes a.ts's place under a new tab id.
  expect(stripIds()).toEqual([CHAT, "f2"]);
  expect(isPreview("f2")).toBe(true);
  expect(fileOfTab("f2")?.getAttribute("title")).toBe("src/b.ts");
  expect(screen.getByRole("heading", { name: "src/b.ts" })).toBeTruthy();
  // A preview is never written: the saved layout holds the chat alone.
  expect(storedLayout()?.files).toEqual({});
});

test("a double click on a Files in this chat row keeps its tab, and the next preview opens a new tab", async () => {
  await chatWithFiles();
  const row = chatFile("src/a.ts");

  // A browser fires click, click, then dblclick for one double click.
  await click(row);
  await click(row);
  await doubleClick(row);

  expect(stripIds()).toEqual([CHAT, "f1"]);
  expect(isPreview("f1")).toBe(false);
  expect(screen.queryByText("Preview · the next file replaces it")).toBeNull();
  expect(storedLayout()?.files).toEqual({ f1: { workspaceId: W, ref: "src/a.ts" } });

  await click(chatFile("src/b.ts"));
  expect(stripIds()).toEqual([CHAT, "f1", "f2"]);
  expect(isPreview("f2")).toBe(true);
});

test("a double click on a preview tab keeps it", async () => {
  await chatWithFiles();
  await click(chatFile("src/a.ts"));
  expect(isPreview("f1")).toBe(true);

  await doubleClick(tabOf("f1"));

  expect(isPreview("f1")).toBe(false);
  expect(screen.queryByRole("button", { name: "Keep open" })).toBeNull();
  await click(chatFile("src/b.ts"));
  expect(stripIds()).toEqual([CHAT, "f1", "f2"]);
});

test("Keep open keeps the preview tab", async () => {
  await chatWithFiles();
  await click(chatFile("src/a.ts"));

  await click(screen.getByRole("button", { name: "Keep open" }));

  expect(isPreview("f1")).toBe(false);
  expect(screen.queryByText("Preview · the next file replaces it")).toBeNull();
  await click(chatFile("src/b.ts"));
  expect(stripIds()).toEqual([CHAT, "f1", "f2"]);
});

test("a first edit in a preview tab keeps it", async () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
  await chatWithFiles();
  await click(chatFile("src/a.ts"));
  await click(screen.getByRole("button", { name: "Edit" }));
  expect(isPreview("f1")).toBe(true);

  act(() =>
    putBuffer({
      workspaceId: W,
      ref: "src/a.ts",
      base: { text: TEXT, sha256: "a".repeat(64), encoding: "utf-8", newline: "lf" },
      text: "edited",
    }),
  );
  await settled();

  expect(isPreview("f1")).toBe(false);
});

test("a file with unsaved changes opens kept, never as a preview", async () => {
  await chatWithFiles();
  act(() =>
    putBuffer({
      workspaceId: W,
      ref: "src/a.ts",
      base: { text: TEXT, sha256: "a".repeat(64), encoding: "utf-8", newline: "lf" },
      text: "edited",
    }),
  );

  await click(chatFile("src/a.ts"));

  expect(stripIds()).toEqual([CHAT, "f1"]);
  expect(isPreview("f1")).toBe(false);
  expect(screen.queryByRole("button", { name: "Keep open" })).toBeNull();
});

test("closing the file tab in front shows the selected chat again, not its neighbour", async () => {
  // [Chat (active), Second]: the file opens after Second, which would be its neighbour.
  await mount({ stored: openTab(openTab(chatAlone(), CHAT2), CHAT), chats: [CHAT, CHAT2] });
  await openFilesTab();
  await doubleClick(treeFile("a.ts"));
  expect(stripIds()).toEqual([CHAT, CHAT2, "f1"]);
  // A file tab in front of the chat's pane takes its body: no Message box until the chat is back.
  expect(screen.queryByLabelText("Message")).toBeNull();

  await click(screen.getByRole("button", { name: "Close: a.ts" }));

  expect(stripIds()).toEqual([CHAT, CHAT2]);
  expect(tabOf(CHAT).getAttribute("aria-selected")).toBe("true");
  expect(storedLayout()?.root).toMatchObject({ active: CHAT });
  expect(screen.getByLabelText("Message")).toBeTruthy();
});

test("closing the file tab in front, with its × or Close file, puts the focus in the chat's Message box", async () => {
  await mount({ stored: chatAlone() });
  await openFilesTab();
  await doubleClick(treeFile("a.ts"));
  expect(screen.queryByLabelText("Message")).toBeNull();

  await click(screen.getByRole("button", { name: "Close: a.ts" }));
  expect(stripIds()).toEqual([CHAT]);
  expect(document.activeElement).toBe(screen.getByLabelText("Message"));

  await doubleClick(treeFile("a.ts"));
  expect(screen.queryByLabelText("Message")).toBeNull();
  await click(screen.getByRole("button", { name: "Close file" }));
  expect(stripIds()).toEqual([CHAT]);
  expect(document.activeElement).toBe(screen.getByLabelText("Message"));
});

test("closing a file tab that sits beside a different chat puts the focus in the selected chat's Message box", async () => {
  // [Chat (active), Second]: the neighbour that takes the front is Second, so closeSideTab shows
  // the selected chat again (its second wish line), and the focus must follow that layout.
  await mount({ stored: openTab(openTab(chatAlone(), CHAT2), CHAT), chats: [CHAT, CHAT2] });
  await openFilesTab();
  await doubleClick(treeFile("a.ts"));
  expect(screen.queryByLabelText("Message")).toBeNull();

  await click(screen.getByRole("button", { name: "Close: a.ts" }));

  expect(tabOf(CHAT).getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(screen.getByLabelText("Message"));
});

test("closing a split file pane's tab, with its × or Close file, puts the focus in the Message box", async () => {
  // The chat, and beside it a file pane holding src/a.ts (the file pane has the focus).
  const split = openFile(chatAlone(), { workspaceId: W, ref: "src/a.ts" }, () => true);
  if (!split) throw new Error("no file pane");
  await mount({ stored: split });
  expect(paneSections()).toHaveLength(2);

  await click(within(pane(1)).getByRole("button", { name: "Close: a.ts" }));
  expect(paneSections()).toHaveLength(0);
  expect(document.activeElement).toBe(screen.getByLabelText("Message"));

  // The same through the file view's own Close file.
  cleanup();
  await mount({ stored: split });
  await click(within(pane(1)).getByRole("button", { name: "Close file" }));
  expect(document.activeElement).toBe(screen.getByLabelText("Message"));
});

test("pressing Keep open puts the focus on the kept tab's button", async () => {
  await chatWithFiles();
  await click(chatFile("src/a.ts"));

  await click(screen.getByRole("button", { name: "Keep open" }));

  expect(isPreview("f1")).toBe(false);
  expect(document.activeElement).toBe(tabOf("f1"));
});

test("a file tab restored in front with no remembered selection selects the chat beside it", async () => {
  // [Chat, a.ts] with the file active, as after a reload: no chat is selected until the restore
  // picks the group's own, so the sidebar keeps its Files in this chat and the About line.
  const stored = must(openFileTab(chatAlone(), { workspaceId: W, ref: "src/a.ts" }, "keep"));
  await mount({ stored });

  expect(tabOf("f1").getAttribute("aria-selected")).toBe("true");
  expect(document.querySelector(".file-tab-about")?.textContent).toBe("AboutChat");
});

test("Quote in chat from a file tab shows the chat and focuses the Message box", async () => {
  await mount({ stored: chatAlone() });
  await openFilesTab();
  await doubleClick(treeFile("a.ts"));
  const content = screen.getByRole("region", { name: "Code content" });
  fireEvent.click(within(content).getByText("1"));

  await click(screen.getByRole("button", { name: "Quote in chat" }));

  const box = screen.getByLabelText("Message") as HTMLTextAreaElement;
  expect(box.value).toBe("`a.ts:1`\n");
  expect(document.activeElement).toBe(box);
  expect(tabOf(CHAT).getAttribute("aria-selected")).toBe("true");
  // The file tab stays in the strip.
  expect(stripIds()).toEqual([CHAT, "f1"]);
});

test("a kept file tab beside the chat comes back after a reload; a preview does not", async () => {
  const first = await chatWithFiles();
  await click(chatFile("src/a.ts"));
  await doubleClick(chatFile("src/a.ts"));
  await click(chatFile("src/b.ts"));
  expect(stripIds()).toEqual([CHAT, "f1", "f2"]);
  expect(isPreview("f2")).toBe(true);
  expect(first.code.file).toHaveBeenCalled();

  cleanup();
  await mount();

  expect(stripIds()).toEqual([CHAT, "f1"]);
  expect(fileOfTab("f1")?.getAttribute("title")).toBe("src/a.ts");
  expect(isPreview("f1")).toBe(false);
});

test("a file tab dragged onto another pane's middle moves into that pane's strip", async () => {
  const stored = focusGroup(
    moveTab(openTab(openTab(singlePane(), CHAT2), CHAT), CHAT2, { group: "g1", zone: "right" }),
    "g1",
  );
  await mount({ stored, chats: [CHAT, CHAT2] });
  expect(paneSections()).toHaveLength(2);
  await openFilesTab();
  await doubleClick(treeFile("a.ts"));
  expect(stripIds(pane(0))).toEqual([CHAT, "f1"]);

  stubRect(pane(1), 600, 800);
  await dropTab(pane(1), "f1", 300, 400);

  expect(stripIds(pane(0))).toEqual([CHAT]);
  expect(stripIds(pane(1))).toEqual([CHAT2, "f1"]);
  expect(fileTexts(pane(1))).toContain("first line");
});

/** 63 pinned file tabs and the chat: 64 tabs, none of which may close for another. */
function noRoom(): PaneLayout {
  let stored = chatAlone();
  for (let n = 1; n <= 63; n++) {
    const next = openFileTab(stored, { workspaceId: W, ref: `src/f${n}.ts` }, "keep");
    if (!next) throw new Error("no room");
    stored = pinTab(next, `f${n}`, true);
  }
  return openTab(stored, CHAT);
}

test("with no tab to make room, the file opens in the middle preview", async () => {
  await mount({ stored: noRoom() });
  await openFilesTab();
  const before = window.sessionStorage.getItem(PANES_STORAGE_KEY);

  await doubleClick(treeFile("a.ts"));

  expect(centerPane()?.textContent).toContain("first line");
  expect(window.sessionStorage.getItem(PANES_STORAGE_KEY)).toBe(before);
});

test.each([
  ["the selected chat's own row", async () => click(chatRow())],
  [
    "an Outline row",
    async () => {
      await click(
        within(screen.getByRole("tablist", { name: "Right sidebar" })).getByRole("tab", {
          name: "Home",
        }),
      );
      await click(document.querySelector(".chat-home-outline-row") as Element);
    },
  ],
])("with the middle preview in front, %s shows the chat again", async (_what, press) => {
  const { viki } = await mount({ stored: noRoom() });
  await act(async () => {
    viki.store.update(CHAT, (view) => ({
      ...view,
      turns: [
        {
          id: "t1",
          user: { text: "Read both files", command: "", at: "2026-12-07T09:00:00Z" },
          blocks: [],
          status: "success",
          usage: null,
          durationMs: 0,
          history: false,
        },
      ],
    }));
  });
  await openFilesTab();
  await doubleClick(treeFile("a.ts"));
  expect(centerPane()).toBeTruthy();

  await press();

  expect(centerPane()).toBeNull();
  expect(conversation().hidden).toBe(false);
});

const SAVED_ARCHIVE = {
  formatVersion: 1 as const,
  kind: "viki-conversation-archive" as const,
  readOnly: true as const,
  session: { sessionId: "saved-session", title: "Saved copy" },
  turns: [],
};
function archiveProps(): Partial<AppProps> {
  const archives: ChatArchivesApi = {
    list: vi.fn(async () => [
      { archive_id: "a1", created_at: "2026-10-20T00:00:00.000Z", byte_size: 1024 },
    ]),
    get: vi.fn(async () => SAVED_ARCHIVE),
    save: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
  };
  const assets: AssetsApi = { upload: vi.fn(), read: vi.fn() };
  const conversationSearch: ConversationSearchApi = {
    search: vi.fn<ConversationSearchApi["search"]>(() => new Promise(() => {})),
    anchor: vi.fn<ConversationSearchApi["anchor"]>(() => new Promise(() => {})),
  };
  return { archives, assets, conversationSearch };
}

async function openSavedCopy(): Promise<void> {
  const saved = document.querySelector<HTMLButtonElement>(".archive-tools li button");
  if (!saved) throw new Error("no saved-copy row");
  await click(saved);
  await waitFor(() => expect(screen.getByRole("button", { name: "Back to chat" })).toBeTruthy());
}

test("a file's tab chosen while a saved copy is open shows the file", async () => {
  const stored = openTab(
    must(openFileTab(chatAlone(), { workspaceId: W, ref: "a.ts" }, "keep")),
    CHAT,
  );
  await mount({ stored, app: archiveProps() });
  await openSavedCopy();

  await click(tabOf("f1"));

  expect(screen.queryByRole("button", { name: "Back to chat" })).toBeNull();
  expect(fileTexts(document)).toContain("first line");
});

test("with a saved copy open, no panes are drawn and an Explorer file opens in the middle preview", async () => {
  await mount({ stored: chatAlone(), app: archiveProps() });
  await openFilesTab();
  await openSavedCopy();
  const before = window.sessionStorage.getItem(PANES_STORAGE_KEY);

  await doubleClick(treeFile("a.ts"));

  expect(centerPane()?.textContent).toContain("first line");
  expect(window.sessionStorage.getItem(PANES_STORAGE_KEY)).toBe(before);
});

test.each([
  ["in the middle", 600, 400],
  ["at the right edge", 1190, 400],
])(
  "a chat dropped %s of the landing leaves its typed text in reach, once",
  async (_where, x, y) => {
    await mount({ stored: chatAlone() });
    await click(document.querySelector(".session-tab-close") as Element);
    expect(stripIds()).toEqual([]);
    const boxes = () => screen.queryAllByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    const holding = () => boxes().filter((box) => box.value === "half written message");
    fireEvent.change(boxes()[0] as HTMLElement, { target: { value: "half written message" } });
    await settled();
    const target = document.querySelector<HTMLElement>("[data-pane]") ?? conversation();
    stubRect(target, 1200, 800);
    await dropTab(target, CHAT, x, y);
    expect(stripIds()).toContain(CHAT);
    const drafts = screen.queryAllByRole("tab", { name: /^Draft/ });
    // Either still on screen in its own pane, or behind one tab.
    expect(holding().length + drafts.length).toBe(1);
    if (drafts[0]) await click(drafts[0]);
    expect(holding()).toHaveLength(1);
  },
);
