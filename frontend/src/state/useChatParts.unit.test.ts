import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import type { ChatPart, SessionRow } from "../protocol";
import type { RestSnapshot, RestStore } from "./rest";
import { AppStore } from "./store";
import { useChatParts } from "./useChatParts";
import { emptyView, type SessionView, type Turn } from "./view";
import type { Viki } from "./viki";

const CLAUDE: ChatPart = { session_id: "claude", provider: "claude", model: null };
const CODEX: ChatPart = { session_id: "codex", provider: "codex", model: null };

function turn(id: string, mark = false): Turn {
  return {
    id,
    user: { text: id, command: "", at: `at ${id}` },
    blocks: [],
    status: "success",
    usage: null,
    durationMs: 0,
    history: true,
    ...(mark ? { earlier: { messages: [], left_out: 0 } } : {}),
  };
}
const view = (sessionId: string, turns: Turn[], more: Partial<SessionView> = {}): SessionView => ({
  ...emptyView(sessionId),
  synced: true,
  historyCursor: null,
  turns,
  ...more,
});
const row = (session_id: string, more: Partial<SessionRow> = {}): SessionRow => ({
  session_id,
  title: `title of ${session_id}`,
  first_prompt: "",
  modified: "",
  entrypoint: "",
  cli_version: "",
  other: false,
  ...more,
});

function open(rows: SessionRow[], views: SessionView[], status: "ready" | "partial" = "ready") {
  const store = new AppStore();
  for (const item of views) store.update(item.sessionId, () => item);
  let listing = { sessions: rows, sessionsStatus: status } as unknown as RestSnapshot;
  const refreshSessions = vi.fn(async () => {});
  const listeners = new Set<() => void>();
  const restStore = {
    refreshSessions,
    getSnapshot: () => listing,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  } as unknown as RestStore;
  const release = vi.fn();
  const observeHistorySession = vi.fn((id: string) => {
    store.update(id, () => view(id, [], { historyCursor: undefined, historyLoading: true }));
    return () => release(id);
  });
  const loadOlder = vi.fn();
  const getChatParts = vi.fn(async (_id: string): Promise<readonly ChatPart[]> => [CLAUDE, CODEX]);
  const viki = { store, actions: { observeHistorySession, loadOlder } } as unknown as Viki;
  const hook = renderHook(() => useChatParts(viki, restStore, { getChatParts }));
  return {
    store,
    hook,
    chats: () => hook.result.current,
    observeHistorySession,
    release,
    loadOlder,
    getChatParts,
    refreshSessions,
    list: (sessions: SessionRow[]) =>
      act(() => {
        listing = { ...listing, sessions };
        for (const listener of listeners) listener();
      }),
    show: (item: SessionView) => act(() => store.update(item.sessionId, () => item)),
  };
}
const texts = (item: { view: SessionView } | undefined) =>
  item?.view.turns.map(({ user }) => user?.text);

test("coming to the top opens the part above for reading, then its older pages", () => {
  const { chats, hook, show, store, observeHistorySession, release, loadOlder } = open(
    [row("codex", { provider: "codex", parts: [CLAUDE, CODEX] })],
    [view("codex", [turn("c", true)])],
  );
  // Nothing is read for a chat that nobody scrolls.
  expect(chats().chat("codex")?.view.historyCursor).toBeTypeOf("string");
  expect(observeHistorySession).not.toHaveBeenCalled();

  act(() => chats().loadOlder("codex"));
  expect(observeHistorySession.mock.calls).toEqual([["claude"]]);
  expect(chats().chat("codex")?.view.historyLoading).toBe(true);
  act(() => chats().loadOlder("codex"));
  show(view("claude", [turn("b")], { historyCursor: "older" }));
  expect(texts(chats().chat("codex"))).toEqual(["b", "c"]);
  expect(observeHistorySession).toHaveBeenCalledTimes(1);
  expect(loadOlder).not.toHaveBeenCalled();

  act(() => chats().loadOlder("codex"));
  expect(loadOlder.mock.calls).toEqual([["claude"]]);
  show(view("claude", [turn("a"), turn("b")]));
  expect(chats().chat("codex")?.view.historyCursor).toBeNull();

  // The lease ends with the chat, not before.
  expect(release).not.toHaveBeenCalled();
  act(() => store.remove("codex"));
  expect(release.mock.calls).toEqual([["claude"]]);
  hook.unmount();
});

test("asking once goes on over a page that shows nothing new", () => {
  // The chat went back to Claude Code. A page of that session can end inside its newest part.
  const { chats, hook, show, loadOlder } = open(
    [row("claude", { parts: [CLAUDE, CODEX, CLAUDE] })],
    [
      view("claude", [turn("e", true), turn("f")], { historyCursor: "page 2" }),
      view("codex", [turn("c", true)]),
    ],
  );
  act(() => chats().loadOlder("claude"));
  expect(loadOlder.mock.calls).toEqual([["claude"]]);
  // An empty page: the reader is still at the top, where no further scroll asks again.
  show(view("claude", [turn("e", true), turn("f")], { historyCursor: "page 3" }));
  expect(loadOlder).toHaveBeenCalledTimes(2);
  show(view("claude", [turn("b"), turn("e", true), turn("f")], { historyCursor: "page 4" }));
  expect(texts(chats().chat("claude"))).toEqual(["b", "c", "e", "f"]);
  expect(loadOlder).toHaveBeenCalledTimes(2);
  hook.unmount();
});

test("a chat goes on under its new session, and what was on screen stays", () => {
  const source = view("claude", [turn("a"), turn("b")]);
  const { chats, hook, store, show, list } = open([row("other"), row("claude")], [source]);
  expect(chats().chat("claude")).toBeUndefined();
  const label = { session_id: "claude", title: "Mine", revision: 3, pinned: true, archived: false };
  const metadata = { sessions: [label], reload: vi.fn() };
  expect(chats().labelled(metadata)).toBe(metadata);

  act(() => {
    store.update("codex", () => view("codex", [turn("c", true)]));
    chats().changed(source, [CLAUDE, CODEX]);
  });
  const before = chats().chat("codex");
  expect(texts(before)).toEqual(["a", "b", "c"]);
  // Its session closes. Nothing is read again, and no turn is drawn anew.
  act(() => store.remove("claude"));
  const after = chats().chat("codex");
  expect(texts(after)).toEqual(["a", "b", "c"]);
  expect(after?.view.turns[0]).toBe(before?.view.turns[0]);

  // One row and one label for the chat, in the same place, before the list knows of it.
  expect(chats().listing.sessions).toEqual([
    row("other"),
    { ...row("claude"), session_id: "codex", provider: "codex", parts: [CLAUDE, CODEX] },
  ]);
  expect(chats().labelled(metadata).sessions).toEqual([{ ...label, session_id: "codex" }]);
  expect(chats().newestOf("claude")).toBe("codex");
  expect(chats().keyOf("codex")).toBe("claude");
  expect([...chats().earlier]).toEqual(["claude"]);
  // The server's own row and label take their place.
  const listed = row("codex", { provider: "codex", title: "Mine", parts: [CLAUDE, CODEX] });
  list([row("other"), listed]);
  expect(chats().listing.sessions).toEqual([row("other"), listed]);
  const moved = { sessions: [label, { ...label, session_id: "codex", revision: 4 }] };
  expect(chats().labelled(moved).sessions).toEqual([moved.sessions[1]]);

  // Another window took the chat further.
  list([row("claude", { parts: [CLAUDE, CODEX, CLAUDE] })]);
  expect(chats().newestOf("codex")).toBe("claude");
  show(view("codex", [turn("c", true), turn("d")]));
  expect(chats().chat("codex")).toBeUndefined();
  hook.unmount();
});

test("a chat that the list does not hold is asked for once", async () => {
  const { chats, hook, show, getChatParts } = open(
    [row("plain")],
    [view("plain", [turn("p", true)]), view("new", [{ ...turn("n"), history: false }])],
  );
  // The list says that `plain` is a chat of one part, and nothing in `new` points to another.
  expect(getChatParts).not.toHaveBeenCalled();
  expect(chats().asking("plain")).toBe(false);

  show(view("codex", [turn("c", true)]));
  expect(chats().asking("codex")).toBe(true);
  show(view("codex", [turn("c", true), turn("d")]));
  expect(getChatParts.mock.calls).toEqual([["codex"]]);
  await act(async () => {});
  expect(chats().asking("codex")).toBe(false);
  expect(chats().partsOf("codex")).toEqual([CLAUDE, CODEX]);

  // No answer: the chat is shown as one part, with its quote.
  getChatParts.mockRejectedValueOnce(new Error("offline"));
  show(view("fork", [turn("f", true)]));
  await act(async () => {});
  expect(chats().asking("fork")).toBe(false);
  expect(chats().partsOf("fork")).toBeUndefined();
  expect(getChatParts).toHaveBeenCalledTimes(2);
  hook.unmount();
});

test("a chat that goes on without a send of this window's is read again, once", async () => {
  const live = (id: string) => ({ ...turn(id, true), history: false });
  const { hook, show, refreshSessions } = open(
    [row("claude", { parts: [CODEX, CLAUDE] })],
    [view("claude", [turn("a", true)]), view("codex", [turn("x")])],
  );
  expect(refreshSessions).not.toHaveBeenCalled();
  show(view("codex", [turn("x"), live("back")]));
  show(view("codex", [turn("x"), live("back"), turn("y")]));
  expect(refreshSessions).toHaveBeenCalledTimes(1);
  // In the chat's newest part it is what this window sent, or already listed.
  show(view("claude", [turn("a", true), live("here")]));
  expect(refreshSessions).toHaveBeenCalledTimes(1);
  hook.unmount();
});

test("while the list leaves chats out, a session it lacks may be an earlier part", async () => {
  const { chats, hook, getChatParts } = open([], [view("claude", [turn("a")])], "partial");
  await act(async () => {});
  expect(getChatParts.mock.calls).toEqual([["claude"]]);
  expect(chats().newestOf("claude")).toBe("codex");
  hook.unmount();
});
