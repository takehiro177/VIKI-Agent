import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  type SessionMetadata,
  type SessionMetadataApi,
  SessionMetadataError,
} from "../../clients/conversations/sessionMetadataApi";
import { readCss, ruleIn } from "../../testing/css";
import { SessionTabs, useSessionMetadata } from "./Sessions";

afterEach(cleanup);
const session: SessionMetadata = {
  session_id: "123e4567-e89b-12d3-a456-426614174000",
  revision: 1,
  title: "Chat",
  pinned: false,
  archived: false,
};

test("tab close is a UI callback and does not select the session", () => {
  const select = vi.fn();
  const close = vi.fn();
  render(
    <SessionTabs
      sessions={[session]}
      selectedId={session.session_id}
      onSelect={select}
      onClose={close}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Close: Chat" }));
  expect(close).toHaveBeenCalledWith(session.session_id);
  expect(select).not.toHaveBeenCalled();
});

test("keyboard arrows move selection and Delete only invokes close", () => {
  const second = {
    ...session,
    session_id: "223e4567-e89b-12d3-a456-426614174000",
    title: "Second",
  };
  const select = vi.fn();
  const close = vi.fn();
  render(
    <SessionTabs
      sessions={[session, second]}
      selectedId={session.session_id}
      onSelect={select}
      onClose={close}
    />,
  );
  const firstTab = screen.getByRole("tab", { name: /Chat/ });
  fireEvent.keyDown(firstTab, { key: "ArrowRight" });
  expect(select).toHaveBeenCalledWith(second.session_id);
  fireEvent.keyDown(firstTab, { key: "Delete" });
  expect(close).toHaveBeenCalledWith(session.session_id);
  expect(select).toHaveBeenCalledTimes(1);
});

test("a 409 from the metadata hook is reported as a conflict, not a generic failure", async () => {
  const api = {
    list: vi.fn(async () => [session]),
    patch: vi.fn(async () => {
      throw new SessionMetadataError(409, "conflict", 2);
    }),
    remove: vi.fn(),
  };
  function Harness() {
    const store = useSessionMetadata(api);
    return (
      <button
        type="button"
        onClick={() => void store.update(session.session_id, { title: "Renamed" })}
      >
        {store.error ?? "save"}
      </button>
    );
  }
  render(<Harness />);
  await waitFor(() => expect(api.list).toHaveBeenCalled());
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "save" })));
  expect(screen.getByRole("button").textContent).toBe("conflict");
});

test("metadata hook uses expected revision zero for an unknown session", async () => {
  const created = { ...session, revision: 1, title: "Created" };
  const api = {
    list: vi.fn(async () => []),
    patch: vi.fn(async (id: string, revision: number) => {
      expect(id).toBe(session.session_id);
      expect(revision).toBe(0);
      return created;
    }),
    remove: vi.fn(),
  };
  function Harness() {
    const store = useSessionMetadata(api);
    return (
      <button
        type="button"
        onClick={() => void store.update(session.session_id, { title: "Created" })}
      >
        create
      </button>
    );
  }
  render(<Harness />);
  await waitFor(() => expect(api.list).toHaveBeenCalled());
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "create" })));
  expect(api.patch).toHaveBeenCalledWith(session.session_id, 0, { title: "Created" });
});

test("a reload already in flight when the remove happens does not bring the row back", async () => {
  let resolveList: (rows: SessionMetadata[]) => void = () => {};
  const api = {
    list: vi.fn(() => new Promise<SessionMetadata[]>((resolve) => (resolveList = resolve))),
    patch: vi.fn(),
    remove: vi.fn(async () => true),
  };
  function Harness() {
    const store = useSessionMetadata(api);
    return (
      <div>
        <span data-testid="count">{store.sessions.length}</span>
        <button type="button" onClick={() => void store.remove(session.session_id)}>
          remove
        </button>
      </div>
    );
  }
  render(<Harness />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "remove" })));
  expect(api.remove).toHaveBeenCalledWith(session.session_id, 0);
  expect(screen.getByTestId("count").textContent).toBe("0");
  await act(async () => resolveList([session]));
  expect(screen.getByTestId("count").textContent).toBe("0");
});

test("an in-flight reload does not resurrect a session recreated after its removal", async () => {
  let resolveList: (rows: SessionMetadata[]) => void = () => {};
  const oldRow = { ...session, revision: 3, title: "Old" };
  const recreated = { ...session, revision: 1, title: "New" };
  const api = {
    list: vi.fn(() => new Promise<SessionMetadata[]>((resolve) => (resolveList = resolve))),
    patch: vi.fn(async () => recreated),
    remove: vi.fn(async () => true),
  };
  function Harness() {
    const store = useSessionMetadata(api);
    const found = store.sessions.find((item) => item.session_id === session.session_id);
    return (
      <div>
        <span data-testid="title">{found?.title ?? "gone"}</span>
        <button type="button" onClick={() => void store.remove(session.session_id)}>
          remove
        </button>
        <button
          type="button"
          onClick={() => void store.update(session.session_id, { title: "New" })}
        >
          update
        </button>
      </div>
    );
  }
  render(<Harness />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "remove" })));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "update" })));
  expect(screen.getByTestId("title").textContent).toBe("New");
  // The stale row from before the delete lands only now; it must not overwrite the re-create.
  await act(async () => resolveList([oldRow]));
  expect(screen.getByTestId("title").textContent).toBe("New");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "update" })));
  expect(api.patch).toHaveBeenLastCalledWith(session.session_id, 1, { title: "New" });
});

test("an update that re-creates a removed session picks up a later reload's server row", async () => {
  const recreated = { ...session, revision: 2, title: "Back" };
  // A later reload sees a row another window has since moved to revision 3.
  const movedElsewhere = { ...session, revision: 3, title: "Moved elsewhere" };
  const api = {
    list: vi.fn(async () => [session]),
    patch: vi.fn(async () => recreated),
    remove: vi.fn(async () => true),
  };
  function Harness() {
    const store = useSessionMetadata(api);
    const found = store.sessions.find((item) => item.session_id === session.session_id);
    return (
      <div>
        <span data-testid="title">{found?.title ?? "gone"}</span>
        <button type="button" onClick={() => void store.remove(session.session_id)}>
          remove
        </button>
        <button
          type="button"
          onClick={() => void store.update(session.session_id, { title: "Back" })}
        >
          update
        </button>
        <button type="button" onClick={() => void store.reload()}>
          reload
        </button>
      </div>
    );
  }
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId("title").textContent).toBe("Chat"));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "remove" })));
  expect(screen.getByTestId("title").textContent).toBe("gone");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "update" })));
  expect(screen.getByTestId("title").textContent).toBe("Back");
  api.list.mockResolvedValueOnce([movedElsewhere]);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "reload" })));
  // This reload starts after the remove, so its generation is newer than the tombstone's stamp:
  // the row is not hidden, and the fresher server revision from another window wins.
  expect(screen.getByTestId("title").textContent).toBe("Moved elsewhere");
});

test("a 409 from remove is reported as a conflict and keeps the row", async () => {
  const api = {
    list: vi.fn(async () => [session]),
    patch: vi.fn(),
    remove: vi.fn(async () => {
      throw new SessionMetadataError(409, "conflict", 2);
    }),
  };
  function Harness() {
    const store = useSessionMetadata(api);
    return (
      <div>
        <span data-testid="count">{store.sessions.length}</span>
        <span data-testid="error">{store.error}</span>
        <button type="button" onClick={() => void store.remove(session.session_id)}>
          remove
        </button>
      </div>
    );
  }
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("1"));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "remove" })));
  expect(screen.getByTestId("count").textContent).toBe("1");
  expect(screen.getByTestId("error").textContent).toBe("conflict");
});

const archiveOnlyRow: SessionMetadata = {
  session_id: session.session_id,
  revision: 5,
  title: "",
  pinned: false,
  archived: true,
};

test("clearArchiveOnly deletes an archive-only label and leaves an earlier error showing", async () => {
  const api = {
    list: vi.fn(async () => [archiveOnlyRow]),
    patch: vi.fn(async () => {
      throw new Error("boom");
    }),
    remove: vi.fn(async () => true),
  };
  let cleared: boolean | undefined;
  function Harness() {
    const store = useSessionMetadata(api);
    return (
      <div>
        <span data-testid="count">{store.sessions.length}</span>
        <span data-testid="error">{store.error}</span>
        <button
          type="button"
          onClick={() => void store.update(archiveOnlyRow.session_id, { title: "x" })}
        >
          update
        </button>
        <button
          type="button"
          onClick={() => {
            void store.clearArchiveOnly(archiveOnlyRow.session_id).then((value) => {
              cleared = value;
            });
          }}
        >
          clear
        </button>
      </div>
    );
  }
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("1"));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "update" })));
  expect(screen.getByTestId("error").textContent).toBe("update_failed");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "clear" })));
  expect(api.remove).toHaveBeenCalledTimes(1);
  expect(api.remove).toHaveBeenCalledWith(archiveOnlyRow.session_id, 5, undefined, "archive-only");
  expect(screen.getByTestId("count").textContent).toBe("0");
  expect(cleared).toBe(true);
  // A failed `update` from before the clear is unrelated: clearArchiveOnly never touches `error`.
  expect(screen.getByTestId("error").textContent).toBe("update_failed");
});

test("clearArchiveOnly makes no request and keeps a row titled, pinned, unread or colored", async () => {
  const titled: SessionMetadata = {
    ...archiveOnlyRow,
    session_id: "623e4567-e89b-12d3-a456-426614174000",
    title: "Keep",
  };
  const pinned: SessionMetadata = {
    ...archiveOnlyRow,
    session_id: "723e4567-e89b-12d3-a456-426614174000",
    pinned: true,
  };
  const unread: SessionMetadata = {
    ...archiveOnlyRow,
    session_id: "923e4567-e89b-12d3-a456-426614174000",
    unread: true,
  };
  const colored: SessionMetadata = {
    ...archiveOnlyRow,
    session_id: "a23e4567-e89b-12d3-a456-426614174000",
    color: "blue",
  };
  const rows = [titled, pinned, unread, colored];
  const api = {
    list: vi.fn(async () => rows),
    patch: vi.fn(),
    remove: vi.fn(async () => true),
  };
  const results = new Map<string, boolean>();
  function Harness() {
    const store = useSessionMetadata(api);
    return (
      <div>
        <span data-testid="count">{store.sessions.length}</span>
        {rows.map((row) => (
          <button
            key={row.session_id}
            type="button"
            onClick={() => {
              void store.clearArchiveOnly(row.session_id).then((value) => {
                results.set(row.session_id, value);
              });
            }}
          >
            {`clear-${row.session_id}`}
          </button>
        ))}
      </div>
    );
  }
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("4"));
  for (const row of rows) {
    await act(async () =>
      fireEvent.click(screen.getByRole("button", { name: `clear-${row.session_id}` })),
    );
  }
  expect(api.remove).not.toHaveBeenCalled();
  expect(screen.getByTestId("count").textContent).toBe("4");
  expect(rows.map((row) => results.get(row.session_id))).toEqual([false, false, false, false]);
});

test("clearArchiveOnly refuses a label with a request pending", async () => {
  let resolvePatch: (row: SessionMetadata) => void = () => {};
  const api = {
    list: vi.fn(async () => [archiveOnlyRow]),
    patch: vi.fn(() => new Promise<SessionMetadata>((resolve) => (resolvePatch = resolve))),
    remove: vi.fn(async () => true),
  };
  let cleared: boolean | undefined;
  function Harness() {
    const store = useSessionMetadata(api);
    return (
      <div>
        <span data-testid="count">{store.sessions.length}</span>
        <button
          type="button"
          onClick={() => void store.update(archiveOnlyRow.session_id, { archived: true })}
        >
          update
        </button>
        <button
          type="button"
          onClick={() => {
            void store.clearArchiveOnly(archiveOnlyRow.session_id).then((value) => {
              cleared = value;
            });
          }}
        >
          clear
        </button>
      </div>
    );
  }
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("1"));
  // This patch stays unresolved through the clear below: the row itself never changes, so only
  // the pending check can refuse the clear.
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "update" })));
  expect(api.patch).toHaveBeenCalledTimes(1);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "clear" })));
  expect(api.remove).not.toHaveBeenCalled();
  expect(cleared).toBe(false);
  expect(screen.getByTestId("count").textContent).toBe("1");
  // Settle the held patch so nothing resolves after the test ends.
  await act(async () => resolvePatch({ ...archiveOnlyRow, revision: 6 }));
});

test("clearArchiveOnly keeps the row and the error untouched when the delete answers conflict", async () => {
  const api = {
    list: vi.fn(async () => [archiveOnlyRow]),
    patch: vi.fn(),
    remove: vi.fn(async () => {
      throw new SessionMetadataError(409, "conflict", 2);
    }),
  };
  let cleared: boolean | undefined;
  function Harness() {
    const store = useSessionMetadata(api);
    return (
      <div>
        <span data-testid="count">{store.sessions.length}</span>
        <span data-testid="error">{store.error}</span>
        <button
          type="button"
          onClick={() => {
            void store.clearArchiveOnly(archiveOnlyRow.session_id).then((value) => {
              cleared = value;
            });
          }}
        >
          clear
        </button>
      </div>
    );
  }
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("1"));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "clear" })));
  expect(screen.getByTestId("count").textContent).toBe("1");
  expect(screen.getByTestId("error").textContent).toBe("");
  expect(cleared).toBe(false);
});

test("clearArchiveOnly keeps the row and the error untouched when the delete throws offline", async () => {
  const api = {
    list: vi.fn(async () => [archiveOnlyRow]),
    patch: vi.fn(),
    remove: vi.fn(async () => {
      throw new Error("offline");
    }),
  };
  let cleared: boolean | undefined;
  function Harness() {
    const store = useSessionMetadata(api);
    return (
      <div>
        <span data-testid="count">{store.sessions.length}</span>
        <span data-testid="error">{store.error}</span>
        <button
          type="button"
          onClick={() => {
            void store.clearArchiveOnly(archiveOnlyRow.session_id).then((value) => {
              cleared = value;
            });
          }}
        >
          clear
        </button>
      </div>
    );
  }
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("1"));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "clear" })));
  expect(screen.getByTestId("count").textContent).toBe("1");
  expect(screen.getByTestId("error").textContent).toBe("");
  expect(cleared).toBe(false);
});

test("clearArchiveOnly drops the row and answers true when the delete resolves false (404)", async () => {
  const api = {
    list: vi.fn(async () => [archiveOnlyRow]),
    patch: vi.fn(),
    remove: vi.fn(async () => false),
  };
  let cleared: boolean | undefined;
  function Harness() {
    const store = useSessionMetadata(api);
    return (
      <div>
        <span data-testid="count">{store.sessions.length}</span>
        <span data-testid="error">{store.error}</span>
        <button
          type="button"
          onClick={() => {
            void store.clearArchiveOnly(archiveOnlyRow.session_id).then((value) => {
              cleared = value;
            });
          }}
        >
          clear
        </button>
      </div>
    );
  }
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("1"));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "clear" })));
  expect(screen.getByTestId("count").textContent).toBe("0");
  expect(cleared).toBe(true);
  expect(screen.getByTestId("error").textContent).toBe("");
});

test("a reload in flight from before the clear does not bring the row back", async () => {
  let resolveList: (rows: SessionMetadata[]) => void = () => {};
  const api = {
    list: vi.fn(() => new Promise<SessionMetadata[]>((resolve) => (resolveList = resolve))),
    patch: vi.fn(),
    remove: vi.fn(async () => true),
  };
  // The initial mount's reload resolves right away; the next one (triggered below) hangs, open
  // to `resolveList`, like the other in-flight-reload tests above.
  api.list.mockResolvedValueOnce([archiveOnlyRow]);
  function Harness() {
    const store = useSessionMetadata(api);
    return (
      <div>
        <span data-testid="count">{store.sessions.length}</span>
        <button type="button" onClick={() => void store.reload()}>
          reload
        </button>
        <button
          type="button"
          onClick={() => void store.clearArchiveOnly(archiveOnlyRow.session_id)}
        >
          clear
        </button>
      </div>
    );
  }
  render(<Harness />);
  await waitFor(() => expect(screen.getByTestId("count").textContent).toBe("1"));
  // This reload starts, and is still in flight, before the clear below runs.
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "reload" })));
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "clear" })));
  expect(screen.getByTestId("count").textContent).toBe("0");
  // The stale pre-delete row from that in-flight reload lands only now; it must not come back.
  await act(async () => resolveList([archiveOnlyRow]));
  expect(screen.getByTestId("count").textContent).toBe("0");
});

const second = { ...session, session_id: "223e4567-e89b-12d3-a456-426614174000", title: "Second" };
const third = { ...session, session_id: "323e4567-e89b-12d3-a456-426614174000", title: "Third" };

test("a strip without the focus has one tab stop, its active tab", () => {
  render(
    <SessionTabs
      sessions={[session, second]}
      selectedId={null}
      activeId={second.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const stops = screen.getAllByRole("tab").filter((tab) => tab.tabIndex === 0);
  expect(stops.map((tab) => tab.textContent)).toEqual(["Second"]);
});

test("a pinned tab has no close button", () => {
  const close = vi.fn();
  render(
    <SessionTabs
      sessions={[session, second]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={close}
      pinned={new Set([session.session_id])}
    />,
  );
  expect(screen.queryByRole("button", { name: "Close: Chat" })).toBeNull();
  expect(screen.getByRole("button", { name: "Close: Second" })).toBeTruthy();
  fireEvent.keyDown(screen.getAllByRole("tab")[0] as HTMLElement, { key: "Delete" });
  expect(close).not.toHaveBeenCalled();
});

test("a pinned tab keeps its pin mark, which unpins; an unpinned tab has no pin button", () => {
  const pin = vi.fn();
  render(
    <SessionTabs
      sessions={[session, second]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      pinned={new Set([session.session_id])}
      onPin={pin}
    />,
  );
  const chat = screen.getByRole("button", { name: "Pin: Chat" });
  expect(chat.getAttribute("aria-pressed")).toBe("true");
  expect(chat.querySelector("svg")).not.toBeNull();
  fireEvent.click(chat);
  expect(pin).toHaveBeenCalledWith(session.session_id, false);
  expect(screen.queryByRole("button", { name: "Pin: Second" })).toBeNull();
});

test("the tab menu starts with Pin or Unpin, even without menuFor", () => {
  const pin = vi.fn();
  render(
    <SessionTabs
      sessions={[session, second]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      pinned={new Set([session.session_id])}
      onPin={pin}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Tab actions: Chat" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Unpin"]);
  fireEvent.click(screen.getByRole("menuitem", { name: "Unpin" }));
  expect(pin).toHaveBeenLastCalledWith(session.session_id, false);
  fireEvent.click(screen.getByRole("button", { name: "Tab actions: Second" }));
  fireEvent.click(screen.getByRole("menuitem", { name: "Pin" }));
  expect(pin).toHaveBeenLastCalledWith(second.session_id, true);
});

test("Pin comes before the items menuFor gives, and a row that cannot be pinned has neither", () => {
  render(
    <SessionTabs
      sessions={[session, { ...second, pinnable: false as const }]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      onPin={vi.fn()}
      menuFor={(id) => (id === session.session_id ? [{ label: "Export", onSelect: vi.fn() }] : [])}
    />,
  );
  expect(screen.queryByRole("button", { name: "Tab actions: Second" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Tab actions: Chat" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Pin",
    "Export",
  ]);
});

test("Ctrl+Shift+Arrow moves a tab past its neighbour", () => {
  const move = vi.fn();
  const select = vi.fn();
  render(
    <SessionTabs
      sessions={[session, second, third]}
      selectedId={second.session_id}
      onSelect={select}
      onClose={vi.fn()}
      onMove={move}
    />,
  );
  const tab = screen.getAllByRole("tab")[1] as HTMLElement;
  fireEvent.keyDown(tab, { key: "ArrowLeft", ctrlKey: true, shiftKey: true });
  expect(move).toHaveBeenLastCalledWith(second.session_id, session.session_id);
  fireEvent.keyDown(tab, { key: "ArrowRight", ctrlKey: true, shiftKey: true });
  expect(move).toHaveBeenLastCalledWith(second.session_id, null);
  expect(select).not.toHaveBeenCalled();
});

test("dropping a dragged tab on another calls onMove", () => {
  const move = vi.fn();
  render(
    <SessionTabs
      sessions={[session, second]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      onMove={move}
    />,
  );
  const store = new Map<string, string>();
  const dataTransfer = {
    setData: (type: string, value: string) => store.set(type, value),
    getData: (type: string) => store.get(type) ?? "",
  };
  const tabs = document.querySelectorAll(".session-tab");
  fireEvent.dragStart(tabs[1] as Element, { dataTransfer });
  fireEvent.drop(tabs[0] as Element, { dataTransfer });
  expect(move).toHaveBeenCalledTimes(1);
  expect(move).toHaveBeenCalledWith(second.session_id, session.session_id);
});

function dragTab(from: number, to: number): void {
  const store = new Map<string, string>();
  const dataTransfer = {
    setData: (type: string, value: string) => store.set(type, value),
    getData: (type: string) => store.get(type) ?? "",
  };
  const tabs = document.querySelectorAll(".session-tab");
  fireEvent.dragStart(tabs[from] as Element, { dataTransfer });
  fireEvent.drop(tabs[to] as Element, { dataTransfer });
}

function renderThreeTabs(move: (id: string, beforeId: string | null) => void, pinned?: string[]) {
  render(
    <SessionTabs
      sessions={[session, second, third]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      onMove={move}
      {...(pinned ? { pinned: new Set(pinned) } : {})}
    />,
  );
}

test("dropping a tab on its right-hand neighbour moves it after that tab", () => {
  const move = vi.fn();
  renderThreeTabs(move);

  dragTab(0, 1);
  expect(move).toHaveBeenLastCalledWith(session.session_id, third.session_id);
  dragTab(0, 2);
  expect(move).toHaveBeenLastCalledWith(session.session_id, null);
  dragTab(2, 0);
  expect(move).toHaveBeenLastCalledWith(third.session_id, session.session_id);
});

test("dropping a tab on a tab of the other group asks for no move past it", () => {
  const move = vi.fn();
  renderThreeTabs(move, [session.session_id]);

  dragTab(0, 1);

  // The target itself is what App's reorder refuses across groups, so the strip stays as it was.
  expect(move).toHaveBeenCalledWith(session.session_id, second.session_id);
});

test("dropping on the last tab of a group moves to the end of that group", () => {
  const move = vi.fn();
  renderThreeTabs(move, [session.session_id, second.session_id]);

  dragTab(0, 1);

  expect(move).toHaveBeenCalledWith(session.session_id, null);
});

test("only Escape stops at the pin, tab menu and close buttons", () => {
  render(
    <SessionTabs
      sessions={[session, second]}
      selectedId={second.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      pinned={new Set([session.session_id])}
      onPin={vi.fn()}
      menuFor={() => [{ label: "Export", onSelect: vi.fn() }]}
    />,
  );
  const seen: string[] = [];
  const spy = (event: KeyboardEvent) => seen.push(event.key);
  window.addEventListener("keydown", spy);
  try {
    for (const name of ["Pin: Chat", "Tab actions: Second", "Close: Second"]) {
      const button = screen.getByRole("button", { name });
      fireEvent.keyDown(button, { key: "Escape" });
      fireEvent.keyDown(button, { key: "n", altKey: true });
    }
  } finally {
    window.removeEventListener("keydown", spy);
  }
  expect(seen).toEqual(["n", "n", "n"]);
});

test("no tab menu renders without menuFor or with an empty list, and no beside button exists", () => {
  const props = {
    sessions: [session],
    selectedId: session.session_id,
    onSelect: vi.fn(),
    onClose: vi.fn(),
  };
  const { rerender } = render(<SessionTabs {...props} />);
  expect(screen.queryByRole("button", { name: "Tab actions: Chat" })).toBeNull();
  expect(screen.queryByText("◧")).toBeNull();
  rerender(<SessionTabs {...props} menuFor={() => []} />);
  expect(screen.queryByRole("button", { name: "Tab actions: Chat" })).toBeNull();
});

test("the tab menu renders its items, skips a disabled one, and calls onSelect for an enabled one", () => {
  const exportItem = vi.fn();
  const deleteItem = vi.fn();
  render(
    <SessionTabs
      sessions={[session]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      menuFor={() => [
        { label: "Export", onSelect: exportItem },
        { label: "Delete", disabled: true, onSelect: deleteItem },
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Tab actions: Chat" }));
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Export",
    "Delete",
  ]);
  fireEvent.click(screen.getByRole("menuitem", { name: "Delete" }));
  expect(deleteItem).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("menuitem", { name: "Export" }));
  expect(exportItem).toHaveBeenCalledTimes(1);
});

test("a tab menu item with a description is described by it; one without draws no description element", () => {
  const remove = vi.fn();
  render(
    <SessionTabs
      sessions={[session]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      menuFor={() => [
        { label: "Export", onSelect: vi.fn() },
        { label: "Delete", disabled: true, description: "Wait for the run.", onSelect: remove },
      ]}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Tab actions: Chat" }));

  // The label stays the item's name; the reason is its description, on a line of its own.
  const described = screen.getByRole("menuitem", {
    name: "Delete",
    description: "Wait for the run.",
  });
  expect(described.getAttribute("aria-disabled")).toBe("true");
  const reason = document.getElementById(described.getAttribute("aria-describedby") ?? "");
  expect(reason?.textContent).toBe("Wait for the run.");
  expect(described.contains(reason)).toBe(true);
  expect(reason?.className).toBe("session-tab-menu-reason");
  fireEvent.click(described);
  expect(remove).not.toHaveBeenCalled();

  const plain = screen.getByRole("menuitem", { name: "Export" });
  expect(plain.hasAttribute("aria-describedby")).toBe(false);
  expect(plain.children).toHaveLength(0);
  expect(plain.className).toBe("mi");
});

test("a described tab menu item lets its row grow to two lines, with the reason in small dim type", () => {
  const sessionsCss = readCss(import.meta.url, "Sessions.css");
  expect(ruleIn(sessionsCss, ".session-tab-menu-item-described")).toMatch(/height:\s*auto/);
  expect(ruleIn(sessionsCss, ".session-tab-menu-item-described")).toMatch(
    /flex-direction:\s*column/,
  );
  expect(ruleIn(sessionsCss, ".session-tab-menu-reason")).toMatch(/font-size:\s*12px/);
  expect(ruleIn(sessionsCss, ".session-tab-menu-reason")).toMatch(/color:\s*var\(--t3\)/);
});

test("a foreign id dropped on a tab calls onMove with that id", () => {
  const move = vi.fn();
  render(
    <SessionTabs
      sessions={[session, second]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      onMove={move}
    />,
  );
  const dataTransfer = { setData: () => {}, getData: () => "foreign-id" };
  const tabs = document.querySelectorAll(".session-tab");
  fireEvent.drop(tabs[0] as Element, { dataTransfer });
  expect(move).toHaveBeenCalledWith("foreign-id", session.session_id);
});

test("activeId marks a pane's active tab only while another tab is the selected one", () => {
  const props = {
    sessions: [session, second],
    onSelect: vi.fn(),
    onClose: vi.fn(),
  };
  const { rerender } = render(
    <SessionTabs {...props} selectedId={null} activeId={second.session_id} />,
  );
  const [first, other] = [...document.querySelectorAll<HTMLElement>(".session-tab")];
  expect(other?.dataset.active).toBe("true");
  expect(first?.hasAttribute("data-active")).toBe(false);
  // Visual only: the active tab is not the selected one.
  expect(screen.getByRole("tab", { name: /Second/ }).getAttribute("aria-selected")).toBe("false");

  rerender(<SessionTabs {...props} selectedId={second.session_id} activeId={second.session_id} />);
  expect(document.querySelectorAll("[data-active]")).toHaveLength(0);
  expect(screen.getByRole("tab", { name: /Second/ }).getAttribute("aria-selected")).toBe("true");
});

test("a disabled function runs only while the tab menu is open", () => {
  const disabled = vi.fn(() => true);
  render(
    <SessionTabs
      sessions={[session]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      menuFor={() => [{ label: "Split right", disabled, onSelect: vi.fn() }]}
    />,
  );
  expect(disabled).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole("button", { name: "Tab actions: Chat" }));

  expect(disabled).toHaveBeenCalled();
  expect(screen.getByRole("menuitem", { name: "Split right" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
});

test("the tablist name comes from paneLabel, else keeps its language default", () => {
  const props = {
    sessions: [session],
    selectedId: session.session_id,
    onSelect: vi.fn(),
    onClose: vi.fn(),
  };
  const { rerender } = render(<SessionTabs {...props} />);
  expect(screen.getByRole("tablist", { name: "Sessions" })).toBeTruthy();
  rerender(<SessionTabs {...props} paneLabel="Left" />);
  expect(screen.getByRole("tablist", { name: "Left tabs" })).toBeTruthy();
});

const fileRow = {
  ...session,
  session_id: "423e4567-e89b-12d3-a456-426614174000",
  file: { name: "README.md", dirty: false, ref: "C:/repo/README.md" },
};

test("a file tab's extension sits outside the truncated stem and carries the path as a tooltip", () => {
  render(
    <SessionTabs
      sessions={[fileRow]}
      selectedId={fileRow.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(document.querySelector(".session-tab-stem")?.textContent).toBe("README");
  expect(document.querySelector(".session-tab-ext")?.textContent).toBe(".md");
  expect(document.querySelector(".session-tab-label")?.getAttribute("title")).toBe(
    "C:/repo/README.md",
  );
});

test("a dotfile's leading dot is not read as an extension", () => {
  const dotfile = { ...fileRow, file: { ...fileRow.file, name: ".env" } };
  render(
    <SessionTabs
      sessions={[dotfile]}
      selectedId={dotfile.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(document.querySelector(".session-tab-stem")?.textContent).toBe(".env");
  expect(document.querySelector(".session-tab-ext")?.textContent).toBe("");
});

test("a file tab's name keeps its real case", () => {
  const shouting = { ...fileRow, file: { ...fileRow.file, name: "README.MD" } };
  render(
    <SessionTabs
      sessions={[shouting]}
      selectedId={shouting.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(document.querySelector(".session-tab-stem")?.textContent).toBe("README");
  expect(document.querySelector(".session-tab-ext")?.textContent).toBe(".MD");
});

test("a dirty file tab shows the unsaved dot; a clean one shows none", () => {
  const dirty = { ...fileRow, file: { ...fileRow.file, dirty: true } };
  const { rerender } = render(
    <SessionTabs
      sessions={[dirty]}
      selectedId={dirty.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(screen.getByLabelText("Unsaved changes").textContent).toBe("●");

  rerender(
    <SessionTabs
      sessions={[fileRow]}
      selectedId={fileRow.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(screen.queryByLabelText("Unsaved changes")).toBeNull();
});

const sessionsCss = readCss(import.meta.url, "Sessions.css");

test("the file extension never shrinks and keeps its case", () => {
  expect(ruleIn(sessionsCss, ".session-tab-ext")).toMatch(/flex:\s*none/);
  expect(ruleIn(sessionsCss, ".session-tab-ext")).toMatch(/text-transform:\s*none/);
});

test("the file stem ellipsizes and keeps its case", () => {
  expect(ruleIn(sessionsCss, ".session-tab-stem")).toMatch(/text-overflow:\s*ellipsis/);
  expect(ruleIn(sessionsCss, ".session-tab-stem")).toMatch(/text-transform:\s*none/);
});

test("a file tab sizes to its name with a max width", () => {
  expect(ruleIn(sessionsCss, ".session-tab:has(.session-tab-stem)")).toMatch(
    /flex:\s*0\s+1\s+auto/,
  );
  expect(ruleIn(sessionsCss, ".session-tab:has(.session-tab-stem)")).toMatch(/max-width:\s*260px/);
});

test("in a tab the folder caption gives way before the title, on the selected tab too", () => {
  // A million, not a thousand: the title's own share of the shortfall must round to nothing, or
  // its ellipsis shows while the caption still has room to give.
  expect(ruleIn(sessionsCss, ".session-tab-select .root-label")).toMatch(/flex:\s*0 1000000 auto/);
  // The selected tab's title is also the header's title, which Conversation.css gives a zero
  // basis: the caption would take its whole width first. From its own width the title outlasts
  // the caption and still fills the tab when there is room.
  expect(ruleIn(sessionsCss, ".session-tab-select .session-tab-label.conversation-title")).toMatch(
    /flex:\s*1 1 auto/,
  );
});

test("a chat tab shrinks from 200px between 150px and 240px; the shown one stays at 250px", () => {
  const rest = ruleIn(sessionsCss, ".session-tab");
  expect(rest).toMatch(/flex:\s*0 1 200px/);
  expect(rest).toMatch(/min-width:\s*min\(150px, 100%\)/);
  expect(rest).toMatch(/max-width:\s*min\(240px, 100%\)/);
  for (const state of ["selected", "active"]) {
    const rule = ruleIn(
      sessionsCss,
      `.session-tab[data-${state}="true"]:not(:has(.session-tab-stem))`,
    );
    expect(rule).toMatch(/flex:\s*0 0 auto/);
    expect(rule).toMatch(/max-width:\s*min\(250px, 100%\)/);
  }
});

test("a file tab's stem sizes to its text so the extension sits right against it", () => {
  expect(ruleIn(sessionsCss, ".session-tab-stem")).toMatch(/flex:\s*0 1 auto/);
});

test("an italic preview title keeps its last letter inside the clipped extension", () => {
  expect(ruleIn(sessionsCss, ".session-tab[data-preview] .session-tab-ext")).toMatch(
    /padding-right:\s*2px/,
  );
});

test("the open file's tab keeps its own width in a crowded strip; the resting tabs shrink", () => {
  // At the 150px floor the open file's tab, with pin, menu and close shown, read "in… .ts".
  for (const state of ["selected", "active"]) {
    expect(
      ruleIn(sessionsCss, `.session-tab[data-${state}="true"]:has(.session-tab-stem)`),
    ).toMatch(/flex-shrink:\s*0/);
  }
});

test("a resting tab hides menu and close until hover or focus; a file tab keeps close", () => {
  // The formatter wraps a long selector, so compare it on one line.
  const flat = sessionsCss.replace(/\s+/g, " ").replace(/\( /g, "(").replace(/ \)/g, ")");
  const resting = String.raw`:not\(\[data-selected="true"\], \[data-active="true"\], :hover, :focus-within\)`;
  expect(flat).toMatch(
    new RegExp(
      `\\.session-tab${resting} \\.session-tab-menu:not\\(\\[aria-expanded="true"\\]\\)\\s*\\{[^}]*display:\\s*none`,
    ),
  );
  expect(flat).toMatch(
    /\.session-tab:not\(:has\(\.session-tab-stem\), \[data-selected="true"\], \[data-active="true"\], :hover, :focus-within\) \.session-tab-close\s*\{[^}]*display:\s*none/,
  );
});

test("the unsaved dot is about 8px and centred on the title's line", () => {
  const rule = ruleIn(sessionsCss, ".session-tab-dirty");
  expect(rule).toMatch(/font-size:\s*8px/);
  expect(rule).toMatch(/line-height:\s*1\b/);
  expect(rule).toMatch(/align-self:\s*center/);
});

/** jsdom lays nothing out: the strip gets a view from x=100 to `view.right`, every tab a 150px
 * box, and a tab's place follows the strip's scroll. `scale` is the text size's root zoom, which
 * makes a rect that much larger than the element's own pixels. */
function layOutStrip(view: { right: number }, scale = 1) {
  const boxOf = (left: number, right: number) =>
    ({ left, right, top: 0, bottom: 30, width: right - left, height: 30 }) as DOMRect;
  function laidOut(this: Element): DOMRect {
    if (this.matches(".session-tabs")) return boxOf(100, view.right);
    const strip = this.parentElement;
    if (!strip || !this.matches(".session-tab")) return boxOf(0, 0);
    const own = [...strip.children].indexOf(this) * 150 - strip.scrollLeft;
    return boxOf(100 + own * scale, 100 + (own + 150) * scale);
  }
  return vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(laidOut);
}

/** jsdom has no ResizeObserver: this one records what it watches and replays a size change. */
function stubResizeObserver() {
  const observers: { run: () => void; seen: Element[]; closed: boolean }[] = [];
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly entry: (typeof observers)[number];
      constructor(callback: ResizeObserverCallback) {
        const run = () => callback([], this as unknown as ResizeObserver);
        this.entry = { run, seen: [], closed: false };
        observers.push(this.entry);
      }
      observe(target: Element) {
        this.entry.seen.push(target);
      }
      disconnect() {
        this.entry.closed = true;
      }
    },
  );
  return { watching: () => observers.filter((item) => !item.closed) };
}

type Tab = typeof session;
const tabsNamed = (...digits: string[]): Tab[] =>
  digits.map((digit) => ({
    ...session,
    session_id: `${digit}23e4567-e89b-12d3-a456-426614174000`,
    title: `Tab ${digit}`,
  }));

test("with larger text the strip scrolls by its own pixels, so the tab lands in view", () => {
  document.documentElement.style.setProperty("--font-scale", "1.5");
  // Two tabs of 225 screen pixels fit.
  const rects = layOutStrip({ right: 550 }, 1.5);
  try {
    const [b, c, d] = tabsNamed("2", "3", "4") as [Tab, Tab, Tab];
    const base = { onSelect: vi.fn(), onClose: vi.fn(), sessions: [session, b, c, d] };
    const { rerender } = render(<SessionTabs {...base} selectedId={d.session_id} />);
    const strip = screen.getByRole("tablist");
    expect(strip.scrollLeft).toBe(300);
    rerender(<SessionTabs {...base} selectedId={b.session_id} />);
    expect(strip.scrollLeft).toBe(150);
  } finally {
    rects.mockRestore();
    document.documentElement.style.removeProperty("--font-scale");
  }
});

test("a strip scrolls itself, and nothing else, to keep the tab its pane shows in view", () => {
  const rects = layOutStrip({ right: 400 });
  // scrollIntoView would also move a clipped ancestor (the shell, the page): never used here.
  const proto = HTMLElement.prototype as unknown as Record<string, unknown>;
  const before = proto.scrollIntoView;
  const outer = vi.fn();
  proto.scrollIntoView = outer;
  try {
    const [b, c, d] = tabsNamed("2", "3", "4") as [Tab, Tab, Tab];
    const base = { onSelect: vi.fn(), onClose: vi.fn() };
    const { rerender } = render(
      <SessionTabs {...base} sessions={[session, b]} selectedId={session.session_id} />,
    );
    const strip = screen.getByRole("tablist");
    expect(strip.scrollLeft).toBe(0);
    // The third tab sits at 400 to 550, right of the 100 to 400 view.
    rerender(<SessionTabs {...base} sessions={[session, b, c]} selectedId={c.session_id} />);
    expect(strip.scrollLeft).toBe(150);
    // A tab opened before it pushes it out of view: the strip follows.
    rerender(<SessionTabs {...base} sessions={[d, session, b, c]} selectedId={c.session_id} />);
    expect(strip.scrollLeft).toBe(300);
    // So does moving it: dragged to the front, it is left of the view.
    rerender(<SessionTabs {...base} sessions={[c, d, session, b]} selectedId={c.session_id} />);
    expect(strip.scrollLeft).toBe(0);
    // A pane without the focus: its own active tab is the one it shows.
    rerender(
      <SessionTabs
        {...base}
        sessions={[c, d, session, b]}
        selectedId={null}
        activeId={b.session_id}
      />,
    );
    expect(strip.scrollLeft).toBe(300);
    // An active tab the strip does not draw: the selected one counts.
    rerender(
      <SessionTabs
        {...base}
        sessions={[c, d, session, b]}
        selectedId={c.session_id}
        activeId="t9"
      />,
    );
    expect(strip.scrollLeft).toBe(0);
    expect(outer).not.toHaveBeenCalled();
  } finally {
    rects.mockRestore();
    if (before === undefined) delete proto.scrollIntoView;
    else proto.scrollIntoView = before;
  }
});

test("a strip that scrolls right starts with a whole tab", () => {
  // The view is 380px wide: two tabs and a half.
  const rects = layOutStrip({ right: 480 });
  try {
    const [b, c, d] = tabsNamed("2", "3", "4") as [Tab, Tab, Tab];
    render(
      <SessionTabs
        sessions={[session, b, c, d]}
        selectedId={d.session_id}
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    );
    // The last tab ends at 600, so 220 would show it; the third tab starts at 300.
    expect(screen.getByRole("tablist").scrollLeft).toBe(300);
  } finally {
    rects.mockRestore();
  }
});

test("a strip the user scrolled away from the shown tab stays put until another tab is shown", () => {
  const view = { right: 400 };
  const rects = layOutStrip(view);
  const { watching } = stubResizeObserver();
  try {
    const [b, c, d] = tabsNamed("2", "3", "4") as [Tab, Tab, Tab];
    const base = { onSelect: vi.fn(), onClose: vi.fn() };
    const { rerender } = render(
      <SessionTabs {...base} sessions={[session, b, c]} selectedId={c.session_id} />,
    );
    const strip = screen.getByRole("tablist");
    expect(strip.scrollLeft).toBe(150);
    // The user scrolls back to the start to look at other tabs: the shown one is out of view.
    strip.scrollLeft = 0;
    fireEvent.scroll(strip);
    // A tab opening in the background and a size change both leave the strip alone.
    rerender(<SessionTabs {...base} sessions={[session, b, c, d]} selectedId={c.session_id} />);
    expect(strip.scrollLeft).toBe(0);
    view.right = 350;
    watching()[0]?.run();
    expect(strip.scrollLeft).toBe(0);
    // Showing another tab is the user's own move: the strip goes to it.
    view.right = 400;
    rerender(<SessionTabs {...base} sessions={[session, b, c, d]} selectedId={d.session_id} />);
    expect(strip.scrollLeft).toBe(300);
    // That tab is whole in view again, so a narrower strip is followed once more.
    view.right = 350;
    watching()[0]?.run();
    expect(strip.scrollLeft).toBe(450);
  } finally {
    rects.mockRestore();
    vi.unstubAllGlobals();
  }
});

test("a strip brings the shown tab back into view when the strip or that tab changes size", () => {
  const view = { right: 550 };
  const rects = layOutStrip(view);
  const { watching } = stubResizeObserver();
  try {
    const [b, c] = tabsNamed("2", "3") as [Tab, Tab];
    const base = { onSelect: vi.fn(), onClose: vi.fn() };
    const { rerender, unmount } = render(
      <SessionTabs {...base} sessions={[session, b, c]} selectedId={c.session_id} />,
    );
    const strip = screen.getByRole("tablist");
    // Three 150px tabs fit the 450px view.
    expect(strip.scrollLeft).toBe(0);
    expect(watching()).toHaveLength(1);
    expect(watching()[0]?.seen).toEqual([strip, strip.children[2]]);
    // The window narrows: a 300px view cuts the shown tab off.
    view.right = 400;
    watching()[0]?.run();
    expect(strip.scrollLeft).toBe(150);
    // Narrower than the tab itself: the tab is shown from its start, and stays there.
    view.right = 200;
    watching()[0]?.run();
    expect(strip.scrollLeft).toBe(300);
    watching()[0]?.run();
    expect(strip.scrollLeft).toBe(300);
    // Another tab is shown: the strip and that tab are watched instead.
    rerender(<SessionTabs {...base} sessions={[session, b, c]} selectedId={session.session_id} />);
    expect(strip.scrollLeft).toBe(0);
    expect(watching()).toHaveLength(1);
    expect(watching()[0]?.seen).toEqual([strip, strip.children[0]]);
    unmount();
    expect(watching()).toEqual([]);
  } finally {
    rects.mockRestore();
    vi.unstubAllGlobals();
  }
});

test("a tab row without lead or pinnable renders exactly as before", () => {
  const { container } = render(
    <SessionTabs
      sessions={[session]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      onPin={vi.fn()}
    />,
  );
  expect(container.querySelector(".session-tab-lead")).toBeNull();
  expect(container.querySelector(".session-tab-select")?.innerHTML).toBe(
    '<span class="session-tab-label" title="Chat">Chat</span>',
  );
  expect(screen.getByRole("button", { name: "Tab actions: Chat" })).not.toBeNull();
});

test("a tab row's lead is drawn before its title inside the tab", () => {
  const { container } = render(
    <SessionTabs
      sessions={[{ ...session, lead: <i data-testid="lead">&gt;_</i> }]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const select = container.querySelector(".session-tab-select");
  const lead = screen.getByTestId("lead");
  expect(lead.parentElement?.className).toBe("session-tab-lead");
  expect(select?.firstElementChild).toBe(lead.parentElement);
  expect(select?.children[1]?.className).toBe("session-tab-label");
});

test("a tab row's mark is drawn right after its title, outside the title's own box", () => {
  const { container } = render(
    <SessionTabs
      sessions={[{ ...session, mark: <i data-testid="mark">?</i> }]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const select = container.querySelector(".session-tab-select");
  const mark = screen.getByTestId("mark");
  expect(mark.parentElement?.className).toBe("session-tab-mark");
  expect(select?.children[0]?.className).toBe("session-tab-label");
  expect(select?.children[1]).toBe(mark.parentElement);
  expect(container.querySelector(".session-tab-label")?.contains(mark)).toBe(false);
});

test("pinnable false leaves out the pin control and keeps the row out of drag-to-pin", () => {
  const other = { ...session, session_id: "223e4567-e89b-12d3-a456-426614174000", title: "Other" };
  const loose = { ...session, pinnable: false as const };
  const onMove = vi.fn();
  const { container } = render(
    <SessionTabs
      sessions={[other, loose]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      onPin={vi.fn()}
      onMove={onMove}
      pinned={new Set([other.session_id])}
    />,
  );
  expect(screen.getByRole("button", { name: "Pin: Other" })).not.toBeNull();
  expect(screen.queryByRole("button", { name: "Pin: Chat" })).toBeNull();
  const tabs = container.querySelectorAll(".session-tab");
  const dataTransfer = { getData: () => session.session_id, setData: () => {} };
  fireEvent.drop(tabs[0] as Element, { dataTransfer });
  expect(onMove).not.toHaveBeenCalled();
  fireEvent.drop(container.querySelector(".session-tabs") as Element, { dataTransfer });
  expect(onMove).toHaveBeenCalledWith(session.session_id, null);
});

const previewRow = { ...fileRow, file: { ...fileRow.file, preview: true } };

test("a preview file tab is marked, italic, titled and read as a preview", () => {
  render(
    <SessionTabs
      sessions={[previewRow]}
      selectedId={previewRow.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  expect(document.querySelector(".session-tab")?.hasAttribute("data-preview")).toBe(true);
  const tab = screen.getByRole("tab");
  expect(tab.getAttribute("title")).toBe("Preview. Double-click to keep it open.");
  expect(document.querySelector(".session-tab-label .sr-only")?.textContent).toBe(" (preview)");
  expect(ruleIn(sessionsCss, ".session-tab[data-preview] .session-tab-label")).toMatch(
    /font-style:\s*italic/,
  );
});

test("a double click on a preview tab keeps it; a kept tab ignores it", () => {
  const onKeep = vi.fn();
  render(
    <SessionTabs
      sessions={[previewRow, { ...fileRow, session_id: "523e4567-e89b-12d3-a456-426614174000" }]}
      selectedId={previewRow.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
      onKeep={onKeep}
    />,
  );
  const [preview, kept] = screen.getAllByRole("tab");
  expect(kept?.getAttribute("title")).toBeNull();
  expect(kept?.closest(".session-tab")?.hasAttribute("data-preview")).toBe(false);
  fireEvent.doubleClick(kept as HTMLElement);
  expect(onKeep).not.toHaveBeenCalled();
  fireEvent.doubleClick(preview as HTMLElement);
  expect(onKeep).toHaveBeenCalledTimes(1);
  expect(onKeep).toHaveBeenCalledWith(previewRow.session_id);
});

test("a tab's hint is its title; a preview tab keeps the preview words", () => {
  render(
    <SessionTabs
      sessions={[{ ...session, hint: "VIKI · Sonnet · low" }, second]}
      selectedId={session.session_id}
      onSelect={vi.fn()}
      onClose={vi.fn()}
    />,
  );
  const [first, other] = screen.getAllByRole("tab");
  expect(first?.getAttribute("title")).toBe("VIKI · Sonnet · low");
  expect(other?.getAttribute("title")).toBeNull();
});

test("Reload drops a label the server no longer lists and keeps one saved during the read", async () => {
  const gone = { session_id: "gone", revision: 3, title: "Gone", pinned: true, archived: false };
  const saved = {
    session_id: "saved",
    revision: 1,
    title: "Saved",
    pinned: false,
    archived: false,
  };
  let answer: (rows: SessionMetadata[]) => void = () => {};
  const api: SessionMetadataApi = {
    list: vi
      .fn<SessionMetadataApi["list"]>()
      .mockResolvedValueOnce([gone])
      .mockImplementation(
        () =>
          new Promise((resolve) => {
            answer = resolve;
          }),
      ),
    patch: vi.fn(async () => saved),
    remove: vi.fn(),
  };
  const { result } = renderHook(() => useSessionMetadata(api));
  await waitFor(() => expect(result.current.sessions).toEqual([gone]));
  let reading: Promise<void> = Promise.resolve();
  act(() => {
    reading = result.current.reload();
  });
  await act(async () => {
    await result.current.update("saved", { title: "Saved" });
  });
  await act(async () => {
    answer([]);
    await reading;
  });
  expect(result.current.sessions).toEqual([saved]);
});

describe("labels changed in another window", () => {
  const label = (over: Partial<SessionMetadata> = {}): SessionMetadata => ({
    session_id: "s1",
    revision: 1,
    title: "Old",
    pinned: false,
    archived: false,
    ...over,
  });
  /** The hook over a server whose rows the test sets; `loadings` holds every `loading` it drew. */
  async function opened(rows: SessionMetadata[]) {
    const server = { rows };
    const clock = { now: 0 };
    const list = vi.fn(async () => server.rows);
    const patch = vi.fn<SessionMetadataApi["patch"]>();
    const api: SessionMetadataApi = { list, patch, remove: vi.fn() };
    const loadings: boolean[] = [];
    const { result } = renderHook(() => {
      const store = useSessionMetadata(api, () => clock.now);
      loadings.push(store.loading);
      return store;
    });
    await waitFor(() => expect(result.current.loading).toBe(false));
    loadings.length = 0;
    const show = (target: EventTarget = window, type = "focus") =>
      act(async () => {
        target.dispatchEvent(new Event(type));
      });
    return { server, clock, list, patch, result, loadings, show };
  }

  test("are read when this window is shown or focused, quietly", async () => {
    const { server, clock, list, result, loadings, show } = await opened([label()]);
    const theirs = label({ revision: 2, title: "Theirs", archived: true });
    server.rows = [theirs];
    clock.now = 10_000;
    await show(document, "visibilitychange");
    expect(result.current.sessions).toEqual([theirs]);
    expect(loadings).not.toContain(true);
    // The focus that comes with the show reads nothing more, and an equal answer keeps the list.
    await show();
    expect(list).toHaveBeenCalledTimes(2);
    const held = result.current.sessions;
    clock.now = 20_000;
    await show();
    expect(list).toHaveBeenCalledTimes(3);
    expect(result.current.sessions).toBe(held);
  });

  test("a hidden window reads nothing, and a failed quiet read changes nothing", async () => {
    const { clock, list, result, loadings, show } = await opened([label()]);
    clock.now = 10_000;
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    await show(document, "visibilitychange");
    expect(list).toHaveBeenCalledTimes(1);
    hidden.mockRestore();
    list.mockRejectedValueOnce(new Error("down"));
    await show();
    expect(list).toHaveBeenCalledTimes(2);
    expect(result.current.sessions).toEqual([label()]);
    expect(result.current.error).toBeNull();
    expect(loadings).not.toContain(true);
  });

  test("a label deleted and made again elsewhere replaces the row held here", async () => {
    const { server, clock, result, show } = await opened([label({ revision: 5 })]);
    const again = label({ revision: 1, title: "Again" });
    server.rows = [again];
    clock.now = 10_000;
    await show();
    expect(result.current.sessions).toEqual([again]);
  });

  test("a refused save reads the current label and still says that it was not made", async () => {
    const { server, patch, result, loadings } = await opened([label()]);
    const theirs = label({ revision: 2, title: "Theirs" });
    server.rows = [theirs];
    patch.mockRejectedValueOnce(new SessionMetadataError(409, "conflict", 2));
    await act(async () => {
      expect(await result.current.update("s1", { title: "Mine" })).toBeNull();
    });
    expect(result.current.sessions).toEqual([theirs]);
    expect(result.current.error).toBe("conflict");
    expect(loadings).not.toContain(true);
    // Trying again now names the revision the server has.
    patch.mockResolvedValueOnce(label({ revision: 3, title: "Mine" }));
    await act(async () => {
      await result.current.update("s1", { title: "Mine" });
    });
    expect(patch).toHaveBeenLastCalledWith("s1", 2, { title: "Mine" });
    expect(result.current.error).toBeNull();
  });
});

test("a plain wheel over a crowded strip scrolls it sideways", () => {
  render(
    <SessionTabs sessions={[session]} selectedId={null} onSelect={vi.fn()} onClose={vi.fn()} />,
  );
  const strip = document.querySelector(".session-tabs") as HTMLElement;
  const turn = (init: WheelEventInit) => {
    strip.scrollLeft = 0;
    // `fireEvent` answers false once a listener has cancelled the event.
    const passedOn = fireEvent.wheel(strip, init);
    return { moved: strip.scrollLeft, passedOn };
  };
  // A strip that fits leaves the wheel alone.
  Object.defineProperty(strip, "clientWidth", { value: 300, configurable: true });
  Object.defineProperty(strip, "scrollWidth", { value: 300, configurable: true });
  expect(turn({ deltaY: 100 })).toEqual({ moved: 0, passedOn: true });
  Object.defineProperty(strip, "scrollWidth", { value: 900, configurable: true });
  expect(turn({ deltaY: 100 })).toEqual({ moved: 100, passedOn: false });
  // A side swipe, Shift+wheel and Ctrl+wheel zoom stay the browser's own.
  expect(turn({ deltaX: 100, deltaY: 10 })).toEqual({ moved: 0, passedOn: true });
  expect(turn({ deltaY: 100, shiftKey: true })).toEqual({ moved: 0, passedOn: true });
  expect(turn({ deltaY: 100, ctrlKey: true })).toEqual({ moved: 0, passedOn: true });
});
